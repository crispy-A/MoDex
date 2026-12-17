'use strict'

/**
 * 文件系统服务：所有磁盘读写都经过这里，负责参数校验、路径安全与统一错误码。
 * 纯 Node 实现（不依赖 electron），便于单元测试；删除操作的「回收站」能力由调用方注入。
 * 返回统一信封 { ok: true, ... } | { ok: false, code, error }，永不 reject。
 */
const fs = require('node:fs')
const fsp = fs.promises
const path = require('node:path')
const crypto = require('node:crypto')
const { hasUtf8Bom, stripUtf8Bom, makeFileVersion } = require('./file-version.js')

const MAX_TEXT_BYTES = 5 * 1024 * 1024
const MAX_NAME_LENGTH = 200
const MARKDOWN_EXTS = new Set(['.md', '.markdown'])
/** 粘贴/拖入图片的单文件上限（与 app://file 代理的 30 MB 对齐，略留余量） */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
/** 图片落到文档目录下的这个子目录（不存在则创建） */
const IMAGE_ASSET_DIR = 'assets'
/** MIME -> 扩展名；只接受这些类型，其余（如 image/x-icon、未知）一律拒绝 */
const IMAGE_MIME_EXTENSIONS = Object.freeze({
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'image/bmp': '.bmp',
  'image/avif': '.avif',
})

// Windows 文件/文件夹名非法字符与保留名
const INVALID_NAME_CHARS = /[\\/:*?"<>|\u0000-\u001f]/
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i
const TRAILING_DOT_OR_SPACE = /[. ]$/

const ERROR_TEXT = {
  EINVAL: '参数不合法',
  ENOENT: '文件或文件夹不存在',
  EEXIST: '同名文件或文件夹已存在',
  EACCES: '没有访问权限，或文件正被其他程序占用',
  EPERM: '没有访问权限，或操作被系统拒绝',
  EBUSY: '文件正被其他程序使用',
  EISDIR: '目标是一个文件夹',
  ENOTDIR: '目标不是文件夹',
  ENOTEMPTY: '文件夹不是空的，无法删除',
  TRASH_FAILED: '无法移入系统回收站，文件未删除',
  ENAMETOOLONG: '名称过长',
  ENOSPC: '磁盘空间不足',
  EROFS: '磁盘为只读',
  TOO_LARGE: '文件超过 5 MB 文本上限',
  BAD_ENCODING: '文件不是有效的 UTF-8 文本',
  NOT_MARKDOWN: '新建文件必须使用 .md 或 .markdown 扩展名',
  IMAGE_TOO_LARGE: '图片超过 20 MB 上限',
  UNSUPPORTED_IMAGE: '不支持的图片类型（支持 PNG / JPEG / GIF / WebP / SVG / BMP / AVIF）',
  UNKNOWN: '操作失败',
}

function fail(code, error, extra) {
  return { ok: false, code, error: error || ERROR_TEXT[code] || ERROR_TEXT.UNKNOWN, ...(extra || {}) }
}

function ok(extra) {
  return { ok: true, ...(extra || {}) }
}

/** 把 Node 错误映射为统一错误码与中文说明 */
function mapError(err, target) {
  if (err && err.code) {
    const known = Object.prototype.hasOwnProperty.call(ERROR_TEXT, err.code)
    const code = known ? err.code : 'UNKNOWN'
    const text = known ? ERROR_TEXT[err.code] : ERROR_TEXT.UNKNOWN
    return fail(code, `${text}（${target || '未知路径'}）`)
  }
  return fail('UNKNOWN', `${ERROR_TEXT.UNKNOWN}（${target || '未知路径'}）`)
}

function isMarkdownPath(targetPath) {
  return MARKDOWN_EXTS.has(path.extname(String(targetPath)).toLowerCase())
}

function requireAbsolutePath(targetPath, label = '路径') {
  if (typeof targetPath !== 'string' || targetPath.trim() === '') {
    return fail('EINVAL', `${label}为空`)
  }
  if (!path.isAbsolute(targetPath)) {
    return fail('EINVAL', `${label}必须是绝对路径：${targetPath}`)
  }
  if (targetPath.includes('\u0000')) {
    return fail('EINVAL', `${label}包含非法字符`)
  }
  return null
}

/**
 * 解析并校验 `fs:save-image` 的目标目录（纯函数，不访问文件系统）。
 *
 * 安全策略（见 docs/CONTRACTS.md saveImage 契约）：
 * - `rawDirPath` 必须是「非空字符串 + 绝对路径」；**先校验再 resolve**，否则空串/相对路径会被
 *   `path.resolve` 变成当前工作目录并被误判为绝对路径；
 * - 只允许当前活动文档所在目录（`dirname(activeFilePath)`），大小写不敏感（Windows 盘符/目录大小写常不一致）；
 *   没有活动文档（未命名或未打开文档）或目录不是活动文档目录时返回 EACCES。
 *
 * @param {unknown} rawDirPath 渲染层传入的 dirPath
 * @param {string|null|undefined} activeFilePath 主进程记录的当前活动文档路径
 * @returns {{ ok: true, dirPath: string } | { ok: false, code: string, error: string }}
 */
function resolveSaveImageDir(rawDirPath, activeFilePath) {
  const invalid = requireAbsolutePath(rawDirPath, '文档目录')
  if (invalid) return invalid
  const dirPath = path.resolve(rawDirPath)

  if (
    typeof activeFilePath !== 'string' ||
    activeFilePath.trim() === '' ||
    !path.isAbsolute(activeFilePath)
  ) {
    return fail('EACCES', '当前没有已保存的活动文档，图片只能保存到当前文档所在目录')
  }
  const activeDir = path.dirname(path.resolve(activeFilePath))
  // 统一小写比较：Windows/macOS 路径大小写不敏感，同一路径的盘符/目录大小写可能不同
  if (activeDir.toLowerCase() !== dirPath.toLowerCase()) {
    return fail('EACCES', '只能把图片保存到当前文档所在目录')
  }
  return ok({ dirPath })
}

/**
 * 判断当前文件 watcher（监听父目录）收到的事件文件名是否命中正在监听的 basename。
 * - `filename` 为空（部分平台/事件不提供文件名）时保守返回 true，交由后续 inspect + 哈希去重兜底；
 * - Windows/macOS 文件系统默认大小写不敏感，按小写比较；其它平台精确比较。
 * 纯函数，便于单测。
 *
 * @param {string|Buffer|null|undefined} filename fs.watch 回调的 filename
 * @param {string} baseName 正在监听的文件名（path.basename）
 * @param {string} [platform] 平台标识（单测可注入）
 */
function matchesWatchedFileName(filename, baseName, platform = process.platform) {
  if (filename === null || filename === undefined || filename === '') return true
  if (typeof baseName !== 'string' || !baseName) return false
  const name = String(filename)
  if (platform === 'win32' || platform === 'darwin') {
    return name.toLowerCase() === baseName.toLowerCase()
  }
  return name === baseName
}

/**
 * 校验文件/文件夹名。
 * @param {string} name 用户输入的名称（可含首尾空格，会被裁剪）
 * @param {{ requireMarkdown?: boolean }} options
 * @returns {{ ok: true, name: string } | { ok: false, code: string, error: string }}
 */
function validateName(name, options = {}) {
  if (typeof name !== 'string') return fail('EINVAL', '名称必须是文本')
  const trimmed = name.trim()
  if (!trimmed) return fail('EINVAL', '名称不能为空')
  if (trimmed.length > MAX_NAME_LENGTH) return fail('EINVAL', `名称不能超过 ${MAX_NAME_LENGTH} 个字符`)
  if (trimmed === '.' || trimmed === '..') return fail('EINVAL', '名称不能是 . 或 ..')
  if (INVALID_NAME_CHARS.test(trimmed)) return fail('EINVAL', '名称不能包含 \\ / : * ? " < > | 等字符')
  if (TRAILING_DOT_OR_SPACE.test(trimmed)) return fail('EINVAL', '名称不能以空格或点结尾')
  if (WINDOWS_RESERVED.test(trimmed)) return fail('EINVAL', `“${trimmed}” 是系统保留名称`)
  if (options.requireMarkdown && !isMarkdownPath(trimmed)) {
    return fail('NOT_MARKDOWN')
  }
  return ok({ name: trimmed })
}

/** 目标是否必须是已存在的目录；返回错误信封或 null */
async function assertDirectory(dirPath) {
  const invalid = requireAbsolutePath(dirPath, '文件夹路径')
  if (invalid) return invalid
  let stat
  try {
    stat = await fsp.stat(dirPath)
  } catch (err) {
    return mapError(err, dirPath)
  }
  if (!stat.isDirectory()) return fail('ENOTDIR', `不是文件夹：${dirPath}`)
  return null
}

/** 列出目录内容（目录在前，文件在后；同类按名称自然排序） */
async function listDir(dirPath) {
  const dirError = await assertDirectory(dirPath)
  if (dirError) return dirError

  let dirents
  try {
    dirents = await fsp.readdir(dirPath, { withFileTypes: true })
  } catch (err) {
    return mapError(err, dirPath)
  }

  const entries = await Promise.all(
    dirents.map(async (dirent) => {
      const fullPath = path.join(dirPath, dirent.name)
      let isDirectory = dirent.isDirectory()
      let size = 0
      let mtimeMs = 0
      try {
        const stat = await fsp.stat(fullPath)
        isDirectory = stat.isDirectory()
        size = isDirectory ? 0 : stat.size
        mtimeMs = stat.mtimeMs
      } catch {
        // 断开的符号链接或权限问题：仍然展示条目，但拿不到尺寸
      }
      return {
        name: dirent.name,
        path: fullPath,
        isDirectory,
        isMarkdown: !isDirectory && isMarkdownPath(fullPath),
        size,
        mtimeMs,
        hidden: dirent.name.startsWith('.'),
      }
    })
  )

  const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' })
  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1
    return collator.compare(a.name, b.name)
  })

  return ok({ path: dirPath, entries })
}

/** 读取 UTF-8 文本（保留原始换行；去掉 BOM） */
async function readFile(filePath) {
  const invalid = requireAbsolutePath(filePath, '文件路径')
  if (invalid) return invalid

  let stat
  try {
    stat = await fsp.stat(filePath)
  } catch (err) {
    return mapError(err, filePath)
  }
  if (stat.isDirectory()) return fail('EISDIR', `目标是文件夹：${filePath}`)
  if (stat.size > MAX_TEXT_BYTES) return fail('TOO_LARGE', `${ERROR_TEXT.TOO_LARGE}：${filePath}`)

  let buffer
  try {
    buffer = await fsp.readFile(filePath)
  } catch (err) {
    return mapError(err, filePath)
  }
  if (buffer.length > MAX_TEXT_BYTES) return fail('TOO_LARGE', `${ERROR_TEXT.TOO_LARGE}：${filePath}`)

  let content
  try {
    // fatal: true —— 遇到非法 UTF-8 序列直接抛错，避免保存时静默损坏内容
    content = new TextDecoder('utf-8', { fatal: true }).decode(stripUtf8Bom(buffer))
  } catch {
    return fail('BAD_ENCODING', `${ERROR_TEXT.BAD_ENCODING}：${filePath}`)
  }
  if (content.includes('\u0000')) return fail('BAD_ENCODING', `${ERROR_TEXT.BAD_ENCODING}：${filePath}`)

  return ok({
    path: filePath,
    content,
    size: buffer.length,
    mtimeMs: stat.mtimeMs,
    // 保存时用于乐观并发校验；hash 覆盖原始字节（含 BOM），避免 mtime 粒度/仅触碰时间造成误判
    version: makeFileVersion(stat, buffer),
    hasBom: hasUtf8Bom(buffer),
  })
}

/** 原子写入：先写同目录临时文件再 rename，失败时清理临时文件 */
async function atomicWrite(filePath, content) {
  const dir = path.dirname(filePath)
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.qm-${process.pid}-${Date.now().toString(36)}.tmp`
  )
  try {
    await fsp.writeFile(tmpPath, content, 'utf8')
    await fsp.rename(tmpPath, filePath)
  } catch (err) {
    await fsp.rm(tmpPath, { force: true }).catch(() => {})
    throw err
  }
}

/** 覆盖写入文本文件（目标必须是已存在的文件或其所在目录存在） */
async function writeFile(filePath, content) {
  const invalid = requireAbsolutePath(filePath, '文件路径')
  if (invalid) return invalid
  if (typeof content !== 'string') return fail('EINVAL', '写入内容必须是文本')
  if (Buffer.byteLength(content, 'utf8') > MAX_TEXT_BYTES) {
    return fail('TOO_LARGE', ERROR_TEXT.TOO_LARGE)
  }

  let stat = null
  try {
    stat = await fsp.stat(filePath)
  } catch (err) {
    if (err.code !== 'ENOENT') return mapError(err, filePath)
  }
  if (stat && stat.isDirectory()) return fail('EISDIR', `目标是文件夹：${filePath}`)

  const dirError = await assertDirectory(path.dirname(filePath))
  if (dirError) return dirError

  try {
    await atomicWrite(filePath, content)
    const after = await fsp.stat(filePath)
    return ok({ path: filePath, size: after.size, mtimeMs: after.mtimeMs })
  } catch (err) {
    return mapError(err, filePath)
  }
}

/** 新建 Markdown 文件（已存在则报 EEXIST） */
async function createFile(dirPath, name, content = '') {
  const dirError = await assertDirectory(dirPath)
  if (dirError) return dirError
  const nameResult = validateName(name, { requireMarkdown: true })
  if (!nameResult.ok) return nameResult
  if (typeof content !== 'string') return fail('EINVAL', '初始内容必须是文本')

  const filePath = path.join(dirPath, nameResult.name)
  try {
    await fsp.writeFile(filePath, content, { encoding: 'utf8', flag: 'wx' })
    const stat = await fsp.stat(filePath)
    return ok({ path: filePath, name: nameResult.name, size: stat.size, mtimeMs: stat.mtimeMs })
  } catch (err) {
    return mapError(err, filePath)
  }
}

/**
 * 生成图片文件名：paste-YYYYMMDD-HHMMSS-<内容哈希前 6 位>.<ext>
 * 同一张图在同一秒内重复粘贴会得到同名，写入时按「已存在即成功」处理，不会产生两个副本。
 * @param {Buffer|Uint8Array} data
 * @param {string} ext 含点，如 '.png'
 * @param {() => Date} [now]
 */
function makeImageFileName(data, ext, now = () => new Date()) {
  const date = now()
  const pad = (value, length = 2) => String(value).padStart(length, '0')
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  const digest = crypto.createHash('sha256').update(data).digest('hex').slice(0, 6)
  return `paste-${stamp}-${digest}${ext}`
}

/**
 * 严格解析 base64 图片数据，返回 Buffer 或错误信封。
 * - 先去掉空白（容忍换行/空格），再校验标准 base64 字母表、末尾 0–2 个 `=` 填充与 4 的倍数长度；
 *   `Buffer.from(str, 'base64')` 会静默忽略非法字符/截断，因此必须先拒绝；
 * - 解码前按长度估算体积，超上限直接 IMAGE_TOO_LARGE，避免为超大 payload 先分配解码缓冲区。
 * @param {unknown} rawBase64
 * @returns {{ ok: true, data: Buffer } | { ok: false, code: string, error: string }}
 */
function decodeImageBase64(rawBase64) {
  if (typeof rawBase64 !== 'string') return fail('EINVAL', '图片数据不是合法的 base64')
  const compact = rawBase64.replace(/\s+/g, '')
  if (compact.length === 0) return fail('EINVAL', '图片数据为空')
  // 标准 base64：4 字符一组，填充只能在末尾且最多 2 个
  if (compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) {
    return fail('EINVAL', '图片数据不是合法的 base64')
  }
  const padding = compact.endsWith('==') ? 2 : compact.endsWith('=') ? 1 : 0
  const decodedLength = (compact.length / 4) * 3 - padding
  if (decodedLength > MAX_IMAGE_BYTES) return fail('IMAGE_TOO_LARGE', ERROR_TEXT.IMAGE_TOO_LARGE)
  return ok({ data: Buffer.from(compact, 'base64') })
}

/**
 * 保存粘贴 / 拖入的图片到 `<dirPath>/assets/`，返回可用于 Markdown 的相对引用。
 * - 只接受 IMAGE_MIME_EXTENSIONS 里的 MIME，按 MIME 决定扩展名（不信任调用方给的文件名）
 * - 单文件 ≤ 20 MB；目录不存在时创建；写入用 wx（不覆盖已有文件，同名视为已存在成功）
 * @param {string} dirPath 文档所在目录（绝对路径）
 * @param {{ mime?: string, data?: Buffer|Uint8Array, base64?: string }} payload
 * @param {{ now?: () => Date }} [options] 时间来源（单测注入）
 * @returns {Promise<{ ok: true, path: string, relative: string, size: number } | { ok: false, code: string, error: string }>}
 */
async function saveImage(dirPath, payload = {}, options = {}) {
  const dirError = await assertDirectory(dirPath)
  if (dirError) return dirError

  const ext = IMAGE_MIME_EXTENSIONS[String(payload.mime || '').toLowerCase()]
  if (!ext) return fail('UNSUPPORTED_IMAGE', ERROR_TEXT.UNSUPPORTED_IMAGE)

  let data = payload.data
  if (data == null && payload.base64 != null) {
    const decoded = decodeImageBase64(payload.base64)
    if (!decoded.ok) return decoded
    data = decoded.data
  }
  if (!(data instanceof Uint8Array) || data.length === 0) return fail('EINVAL', '图片数据为空')
  if (data.length > MAX_IMAGE_BYTES) return fail('IMAGE_TOO_LARGE', ERROR_TEXT.IMAGE_TOO_LARGE)

  const assetsDir = path.join(dirPath, IMAGE_ASSET_DIR)
  try {
    await fsp.mkdir(assetsDir, { recursive: true })
  } catch (err) {
    return mapError(err, assetsDir)
  }

  const fileName = makeImageFileName(data, ext, options.now)
  const filePath = path.join(assetsDir, fileName)
  try {
    await fsp.writeFile(filePath, data, { flag: 'wx' })
  } catch (err) {
    if (err.code !== 'EEXIST') return mapError(err, filePath)
    // 同名已存在（同一张图重复粘贴）：复用已有文件
  }

  const stat = await fsp.stat(filePath).catch(() => null)
  return ok({
    path: filePath,
    // Markdown 里的相对引用，始终用正斜杠
    relative: `${IMAGE_ASSET_DIR}/${fileName}`,
    size: stat ? stat.size : data.length,
  })
}

/** 新建文件夹（已存在则报 EEXIST） */
async function createFolder(dirPath, name) {
  const dirError = await assertDirectory(dirPath)
  if (dirError) return dirError
  const nameResult = validateName(name)
  if (!nameResult.ok) return nameResult

  const folderPath = path.join(dirPath, nameResult.name)
  try {
    await fsp.mkdir(folderPath)
    return ok({ path: folderPath, name: nameResult.name })
  } catch (err) {
    return mapError(err, folderPath)
  }
}

/** 重命名文件或文件夹（支持仅大小写变化的改名） */
async function rename(targetPath, newName) {
  const invalid = requireAbsolutePath(targetPath, '路径')
  if (invalid) return invalid
  const nameResult = validateName(newName)
  if (!nameResult.ok) return nameResult

  let stat
  try {
    stat = await fsp.lstat(targetPath)
  } catch (err) {
    return mapError(err, targetPath)
  }
  if (!stat.isFile() && !stat.isDirectory() && !stat.isSymbolicLink()) {
    return fail('EINVAL', '只能重命名文件或文件夹')
  }

  const parentDir = path.dirname(targetPath)
  const nextPath = path.join(parentDir, nameResult.name)
  if (nextPath === targetPath) return ok({ path: nextPath, name: nameResult.name })

  const isCaseOnly = nextPath.toLowerCase() === targetPath.toLowerCase()
  if (!isCaseOnly) {
    try {
      await fsp.lstat(nextPath)
      return fail('EEXIST', `${ERROR_TEXT.EEXIST}：${nameResult.name}`)
    } catch (err) {
      if (err.code !== 'ENOENT') return mapError(err, nextPath)
    }
  }

  try {
    if (isCaseOnly) {
      // Windows 大小写不敏感，直接 rename 会变成空操作，用临时名中转
      const tempPath = path.join(parentDir, `.qm-rename-${process.pid}-${Date.now().toString(36)}`)
      await fsp.rename(targetPath, tempPath)
      try {
        await fsp.rename(tempPath, nextPath)
      } catch (err) {
        await fsp.rename(tempPath, targetPath).catch(() => {})
        throw err
      }
    } else {
      await fsp.rename(targetPath, nextPath)
    }
    return ok({ path: nextPath, name: nameResult.name })
  } catch (err) {
    return mapError(err, targetPath)
  }
}

/**
 * 删除文件或空文件夹。
 * @param {string} targetPath
 * @param {{ trash?: (p: string) => Promise<void> }} [options] 注入回收站实现（主进程用 shell.trashItem）
 */
async function remove(targetPath, options = {}) {
  const invalid = requireAbsolutePath(targetPath, '路径')
  if (invalid) return invalid

  let stat
  try {
    stat = await fsp.lstat(targetPath)
  } catch (err) {
    return mapError(err, targetPath)
  }

  const isDirectory = stat.isDirectory()
  if (isDirectory) {
    try {
      const children = await fsp.readdir(targetPath)
      if (children.length > 0) return fail('ENOTEMPTY', `${ERROR_TEXT.ENOTEMPTY}：${targetPath}`)
    } catch (err) {
      return mapError(err, targetPath)
    }
  }

  // 删除只走「移入回收站」这一条破坏性路径：回收站不可用时中止并保留文件，
  // 绝不静默回退为永久删除（确认文案向用户承诺了可以从回收站恢复）。
  if (typeof options.trash === 'function') {
    try {
      await options.trash(targetPath)
    } catch (err) {
      return fail('TRASH_FAILED', `${ERROR_TEXT.TRASH_FAILED}：${targetPath}`)
    }
    return ok({ path: targetPath, trashed: true })
  }

  // 只有调用方显式不传回收站实现（单测 / 无 shell 环境）时才直接删除
  try {
    if (isDirectory) await fsp.rmdir(targetPath)
    else await fsp.rm(targetPath)
  } catch (err) {
    return mapError(err, targetPath)
  }

  return ok({ path: targetPath, trashed: false })
}

/** 查询单个路径的信息；不存在时返回 exists:false（不是错误） */
async function pathInfo(targetPath) {
  const invalid = requireAbsolutePath(targetPath, '路径')
  if (invalid) return invalid

  const base = {
    path: targetPath,
    name: path.basename(targetPath),
    dir: path.dirname(targetPath),
    dirName: path.basename(path.dirname(targetPath)),
    ext: path.extname(targetPath),
    isMarkdown: isMarkdownPath(targetPath),
  }

  try {
    const stat = await fsp.stat(targetPath)
    return ok({
      ...base,
      exists: true,
      isDirectory: stat.isDirectory(),
      size: stat.isDirectory() ? 0 : stat.size,
      mtimeMs: stat.mtimeMs,
    })
  } catch (err) {
    if (err.code === 'ENOENT') {
      return ok({ ...base, exists: false, isDirectory: false, size: 0, mtimeMs: 0 })
    }
    return mapError(err, targetPath)
  }
}

module.exports = {
  MAX_TEXT_BYTES,
  MAX_IMAGE_BYTES,
  IMAGE_ASSET_DIR,
  IMAGE_MIME_EXTENSIONS,
  MAX_NAME_LENGTH,
  ERROR_TEXT,
  fail,
  ok,
  mapError,
  isMarkdownPath,
  resolveSaveImageDir,
  matchesWatchedFileName,
  validateName,
  listDir,
  readFile,
  writeFile,
  saveImage,
  makeImageFileName,
  createFile,
  createFolder,
  rename,
  remove,
  pathInfo,
}
