/**
 * 主进程加固回归（task-7：当前文件监听 / 渲染崩溃关窗 / 自写抑制契约）。
 *
 * main.js 依赖 Electron，无法在纯 Node 下直接 import；因此这里分两层验证：
 * 1) 可测纯逻辑直接调用（父目录事件 basename 过滤、save-service 的 lastWrite 与 inspect 契约）；
 * 2) 无法脱离 Electron 的接线用静态门禁锁定（当前文件监听父目录、崩溃后关窗放行），
 *    行为级验证由 e2e 的外部变更 / 崩溃关窗场景覆盖。静态门禁写法与 tests/qa-package.test.mjs 一致。
 * 运行：node --test tests/main-hardening.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import fsService from '../src/main/fs-service.js'
import saveServiceModule from '../src/main/save-service.js'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const mainSource = fs.readFileSync(path.join(projectRoot, 'src', 'main', 'main.js'), 'utf8')

/** 截取源码中 [startMarker, endMarker) 区间；标记缺失直接让测试失败 */
function sectionBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.ok(start >= 0, `找不到起点：${startMarker}`)
  const end = source.indexOf(endMarker, start + startMarker.length)
  assert.ok(end > start, `找不到终点：${endMarker}`)
  return source.slice(start, end)
}

// ---------------------------------------------------------------------------
// 当前文件 watcher：父目录事件按 basename 过滤
// ---------------------------------------------------------------------------

test('matchesWatchedFileName：命中当前文件 basename；文件名缺失时保守检查；临时文件不误触', () => {
  // 正常命中 / 其它文件被过滤
  assert.equal(fsService.matchesWatchedFileName('note.md', 'note.md', 'linux'), true)
  assert.equal(fsService.matchesWatchedFileName('other.md', 'note.md', 'linux'), false)
  // 原子写临时文件（同目录）不得触发外部变更检查
  assert.equal(
    fsService.matchesWatchedFileName('.modex-save-note.md-1234-abc.tmp', 'note.md', 'linux'),
    false
  )
  // Windows / macOS 文件系统大小写不敏感
  assert.equal(fsService.matchesWatchedFileName('NOTE.MD', 'note.md', 'win32'), true)
  assert.equal(fsService.matchesWatchedFileName('Note.Md', 'note.md', 'darwin'), true)
  assert.equal(fsService.matchesWatchedFileName('NOTE.MD', 'note.md', 'linux'), false)
  // 平台/事件未提供 filename（null / undefined / 空串）→ 保守触发检查，由 inspect + 哈希去重兜底
  for (const missing of [null, undefined, '']) {
    assert.equal(fsService.matchesWatchedFileName(missing, 'note.md'), true)
  }
  // 中文 / 空格文件名
  assert.equal(fsService.matchesWatchedFileName('我的 笔记.md', '我的 笔记.md', 'win32'), true)
  // 空 basename 不应命中任何具体文件名
  assert.equal(fsService.matchesWatchedFileName('note.md', '', 'win32'), false)
})

test('main.js：当前文件监听父目录并按 basename 过滤（原子替换 / 删除重建后仍有效）', () => {
  // 不得再直接 fs.watch(file)：原子 rename 或删除重建会让文件级 watcher 失效
  assert.ok(!/fs\.watch\(\s*next\b/.test(mainSource), '不得再直接监听文件路径（fs.watch(next)）')
  assert.match(mainSource, /const dir = path\.dirname\(next\)/)
  assert.match(mainSource, /const baseName = path\.basename\(next\)/)
  assert.match(mainSource, /fs\.watch\(\s*dir\s*,\s*\{\s*persistent:\s*false\s*\}/)
  assert.match(mainSource, /fsService\.matchesWatchedFileName\(filename,\s*baseName\)/)

  // 保留原有语义：150ms 防抖、inspect、3s 自写抑制、发送去重、deleted / changed 事件
  assert.match(mainSource, /const ACTIVE_FILE_DEBOUNCE_MS = 150/)
  assert.match(mainSource, /const ACTIVE_FILE_SELF_WRITE_WINDOW_MS = 3000/)
  assert.match(mainSource, /saveService\.inspect\(target\)/)
  assert.match(mainSource, /lastWrite\.hash === version\.hash/)
  assert.match(mainSource, /activeFileLastSent === version\.hash/)
  assert.match(mainSource, /kind:\s*'deleted'/)
  assert.match(mainSource, /kind:\s*'changed'/)
  // 同一路径重复设置（保存成功后渲染层再次调用）复用父目录 watcher，不重建、不丢排队中的检查
  assert.match(mainSource, /next === activeFilePath && activeFileWatcher/)
})

test('main.js：父目录监听 error / 无法监听时记录日志并降级；切文档与关窗清理', () => {
  const setActiveSection = sectionBetween(
    mainSource,
    'async function setActiveFile',
    '// ---------------------------------------------------------------- 窗口'
  )
  // error 不再被静默吞掉；父目录不可监听时保留 activeFilePath 并降级
  assert.match(setActiveSection, /watcher\.on\('error'/)
  assert.match(setActiveSection, /当前文件所在目录监听中断/)
  assert.match(setActiveSection, /无法监听当前文件所在目录/)
  assert.match(setActiveSection, /activeFileWatcher = null/)
  assert.match(setActiveSection, /stopActiveFileWatcher\(\)/)

  // 关窗时停止当前文件 watcher 并清空活动路径
  const closedSection = sectionBetween(mainSource, "win.on('closed'", '// 调试/验收钩子')
  assert.match(closedSection, /stopActiveFileWatcher\(\)/)
  assert.match(closedSection, /activeFilePath = null/)
})

test('watcher 自写抑制依赖：save 后 getLastWrite 与 inspect 哈希一致，外部改写后哈希变化', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'modex-watch-contract-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }).catch(() => {}))
  const file = path.join(dir, 'note.md')
  await fsp.writeFile(file, '# note\n', 'utf8')
  const service = saveServiceModule.createSaveService()

  const before = await service.inspect(file)
  assert.equal(before.ok, true)
  const saved = await service.save({
    filePath: file,
    content: '# note v2\n',
    mode: 'update',
    baseVersion: before.version,
  })
  assert.equal(saved.ok, true)

  // save-service 在 rename 发布后记录 lastWrite；watcher 事件到达时用同一哈希判断自写
  const lastWrite = service.getLastWrite(file)
  assert.ok(lastWrite, 'save 成功后应记录 lastWrite')
  assert.equal(lastWrite.hash, saved.version.hash)
  assert.ok(Date.now() - lastWrite.at < 5000)
  const afterSave = await service.inspect(file)
  assert.equal(afterSave.ok, true)
  assert.equal(afterSave.version.hash, lastWrite.hash)

  // 外部改写：inspect 哈希变化 → 不满足自写抑制条件，watcher 应报告 changed
  await fsp.appendFile(file, '\n外部修改\n', 'utf8')
  const external = await service.inspect(file)
  assert.equal(external.ok, true)
  assert.notEqual(external.version.hash, lastWrite.hash)

  // Windows 路径大小写不敏感：save 与 setActiveFile 的路径大小写不同也能命中自写记录
  if (process.platform === 'win32') {
    assert.equal(service.getLastWrite(file.toUpperCase()).hash, saved.version.hash)
  }
})

// ---------------------------------------------------------------------------
// 渲染进程崩溃后关窗
// ---------------------------------------------------------------------------

test('main.js：渲染进程崩溃后关窗直接放行，正常脏文档仍走自动保存后关闭', () => {
  assert.match(mainSource, /let rendererGone = false/)

  // 新窗口创建时重置崩溃标记（上一个崩溃窗口的状态不得泄漏）
  const createSection = sectionBetween(
    mainSource,
    'function createWindow()',
    'const options = restoreWindowState'
  )
  assert.match(createSection, /rendererGone = false/, 'createWindow 应重置 rendererGone')

  // render-process-gone：置 rendererGone=true、isDirty=false，清理 30s 关闭确认锁
  const goneSection = sectionBetween(
    mainSource,
    "win.webContents.on('render-process-gone'",
    "win.on('resize'"
  )
  assert.match(goneSection, /rendererGone = true/)
  assert.match(goneSection, /isDirty = false/)
  assert.match(goneSection, /closeDialogOpen = false/)
  assert.match(goneSection, /clearTimeout\(pendingCloseTimeout\)/)
  assert.match(goneSection, /stopActiveFileWatcher\(\)/, '崩溃后应停止当前文件监听，不再向死进程推送事件')

  // close：forceClose || !isDirty || rendererGone 时放行；正常路径保留自动保存后关闭
  const closeSection = sectionBetween(mainSource, "win.on('close'", "win.on('closed'")
  assert.match(closeSection, /if \(forceClose \|\| !isDirty \|\| rendererGone\) return/)
  assert.match(closeSection, /event\.preventDefault\(\)/)
  assert.match(closeSection, /sendToRenderer\('app:close-requested'\)/)
  assert.match(closeSection, /30000/)

  // 窗口销毁时清理关闭锁与崩溃标记
  const closedSection = sectionBetween(mainSource, "win.on('closed'", '// 调试/验收钩子')
  assert.match(closedSection, /rendererGone = false/)
  assert.match(closedSection, /closeDialogOpen = false/)
  assert.match(closedSection, /clearTimeout\(pendingCloseTimeout\)/)
})
