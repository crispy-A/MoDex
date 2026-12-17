/**
 * 渲染层修复回归契约（源码级）：
 * 6 项修复里涉及浏览器事件 / 保存链 / 启动流程的部分无法在 Node 里直接执行，
 * 这里对 app.js / settings.js / settings-backup.js / util.js 的关键接线做源码断言；
 * 纯函数行为由 qa-render-helpers / qa-editor / settings-backup / shortcuts 测试覆盖，
 * 真实 Ctrl+Z、菜单焦点、设置页快捷键与保存中外部变更由 e2e 验证。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')

const appJs = read('src/renderer/js/app.js')
const settingsJs = read('src/renderer/js/settings.js')
const backupJs = read('src/renderer/js/settings-backup.js')
const utilJs = read('src/renderer/js/util.js')

/** 按花括号配对截取任意函数（顶层或嵌套）的源码，避免脆弱的逐行正则 */
function functionBody(source, name) {
  const start = source.search(new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`))
  assert.notEqual(start, -1, `缺少函数 ${name}`)
  // 先跳过参数列表（默认参数里可能含对象字面量 {}），再定位函数体左花括号
  const parenOpen = source.indexOf('(', start)
  let parenDepth = 0
  let afterParams = -1
  for (let index = parenOpen; index < source.length; index += 1) {
    if (source[index] === '(') parenDepth += 1
    else if (source[index] === ')') {
      parenDepth -= 1
      if (parenDepth === 0) {
        afterParams = index + 1
        break
      }
    }
  }
  assert.notEqual(afterParams, -1, `无法定位函数 ${name} 的参数列表结尾`)
  const open = source.indexOf('{', afterParams)
  assert.notEqual(open, -1, `无法定位函数 ${name} 的左花括号`)
  let depth = 0
  for (let index = open; index < source.length; index += 1) {
    const char = source[index]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, index + 1)
    }
  }
  throw new Error(`无法截取函数 ${name}`)
}

test('设置备份导入：仅显式指令数组覆盖，未提供时保留现有自定义指令', () => {
  // app.js：commands=null 时不保存指令；只有 Array.isArray 才覆盖（空数组 = 清空）
  const applyImported = functionBody(appJs, 'applyImportedSettings')
  assert.ok(applyImported.includes('commands = null'), 'applyImportedSettings 默认 commands 应为 null')
  assert.ok(
    applyImported.includes('if (Array.isArray(commands)) await saveAiCommands(commands)'),
    '仅显式数组才保存自定义指令'
  )
  // settings-backup.js：未提供 aiCustomCommands → commands=null；顶层或 settings 内显式数组才返回数组
  const parse = functionBody(backupJs, 'parseSettingsBackup')
  assert.ok(parse.includes('readBackupCommands(raw, source)'))
  assert.ok(parse.includes('commands === null'), '无 patch 且无显式指令时才报「没有可导入的设置项」')
  const reader = functionBody(backupJs, 'readBackupCommands')
  assert.ok(reader.includes('Array.isArray(raw.aiCustomCommands)'))
  assert.ok(reader.includes('Array.isArray(source.aiCustomCommands)'))
  assert.ok(/return null\s*\n\}/.test(reader), '未显式提供指令数组时返回 null')
  // settings.js：提示同时兼容 null / 空数组 / 非空数组
  const importFn = functionBody(settingsJs, 'importSettingsBackup')
  assert.ok(importFn.includes('Array.isArray(parsed.commands)'))
  assert.ok(importFn.includes('已保留现有指令'))
  assert.ok(importFn.includes('已清空自定义指令'))
  assert.ok(importFn.includes('并导入 ${commandCount} 条自定义指令'))
})

test('启动恢复：关闭恢复且无 initial.root 时清空运行时根状态，保留持久值', () => {
  const clear = functionBody(appJs, 'clearRuntimeRootFolders')
  for (const fragment of [
    'state.rootFolders = []',
    'state.activeFolder = null',
    "appEl.dataset.hasRoot = 'false'",
    'syncRootsWatcher([])',
    'syncDisabledStates()',
  ]) {
    assert.ok(clear.includes(fragment), `clearRuntimeRootFolders 缺少 ${fragment}`)
  }
  // 不能清空 / 覆盖 settings.openFolders 持久值（否则重新开启恢复后无法恢复）
  assert.equal(/settings\.openFolders\s*=|persistSettings/.test(clear), false)

  // boot 用纯函数判定，initial.root 仍打开，失败 / 无根时清空运行时状态
  const boot = functionBody(appJs, 'boot')
  assert.ok(boot.includes('const startup = resolveStartupRoots(state.settings, initial.root)'))
  assert.ok(boot.includes('await replaceRoots(startup.roots, startup.active)'))
  assert.ok(boot.includes('await openRoot(startup.initialRoot)'))
  assert.ok(boot.includes('if (!opened) clearRuntimeRootFolders()'))
  const startupBlock = boot.slice(boot.indexOf('const startup = '))
  assert.ok(
    /if \(startup\.mode === 'restore'\)[\s\S]*?else if \(startup\.mode === 'initial'\)[\s\S]*?else \{[\s\S]*?clearRuntimeRootFolders\(\)/.test(
      startupBlock
    ),
    '无 restoredRoots 且无 initial.root 的 else 分支应清空运行时状态'
  )
})

test('设置页快捷键隔离：capture 吞掉除 Ctrl+, 外的 Ctrl/Meta 组合；app.js 只放行 app:settings', () => {
  const capture = functionBody(settingsJs, 'onKeydownCapture')
  // 录制态 / Esc / Tab / Ctrl+F 搜索逻辑保留
  assert.ok(capture.includes('if (recordingShortcutId)'))
  assert.ok(capture.includes("event.key === 'Escape'"))
  assert.ok(capture.includes("event.key === 'Tab'"))
  assert.ok(capture.includes("key === 'f' || event.code === 'KeyF'"))
  assert.ok(capture.includes('focusWithoutScroll(searchInput)'))
  // 兜底：除 Ctrl+, 外的 Ctrl/Meta 组合只 stopPropagation；不 preventDefault（保留原生编辑行为）
  assert.ok(
    capture.includes('if (!isSettingsShortcutPassthrough(event, getSettings().shortcuts)) event.stopPropagation()'),
    '改绑后的 app:settings 组合也应放行，其余 Ctrl/Meta 组合只 stopPropagation'
  )
  assert.equal(settingsJs.includes('MODIFIER_KEY_BLOCKLIST'), false, '旧的固定键位黑名单应移除')
  assert.ok(settingsJs.includes('export function isSettingsShortcutPassthrough(event, shortcuts = {})'))
  // 录制态仍会 preventDefault + stopPropagation（handleShortcutKey 内部）
  const recordKey = functionBody(settingsJs, 'handleShortcutKey')
  assert.ok(recordKey.includes('event.preventDefault()'))
  assert.ok(recordKey.includes('event.stopPropagation()'))

  // app.js：设置页打开时仅放行 app:settings；Escape 分支不再关闭后台浮层
  const keydown = functionBody(appJs, 'onGlobalKeydown')
  assert.ok(keydown.includes('if (settingsPage?.isOpen?.() && !isShortcutAllowedInSettings(action)) return'))
  const escapeGuard = keydown.indexOf('if (settingsPage?.isOpen?.()) return')
  assert.notEqual(escapeGuard, -1, 'Escape 分支应有设置页打开时的提前返回')
  assert.ok(escapeGuard < keydown.indexOf('if (appMenuOpenKind)'), 'Escape guard 必须在关闭菜单之前')
  assert.ok(
    keydown.indexOf('isShortcutAllowedInSettings(action)') < keydown.indexOf('void dispatch(action)'),
    '设置页模态门控必须在 dispatch 之前'
  )
})

test('应用菜单 / 工具栏入口保持编辑器焦点（mousedown preventDefault）', () => {
  const index = appJs.indexOf('keepFocusOnMousedown([')
  assert.notEqual(index, -1, 'boot 应调用 keepFocusOnMousedown 统一绑定')
  const snippet = appJs.slice(index, index + 260)
  for (const selector of ["$('#context-menu')", "$('#app-menu')", "$('#app-submenu')", "...$$('[data-app-menu]')"]) {
    assert.ok(snippet.includes(selector), `应把 ${selector} 加入保焦点绑定`)
  }
  // 旧的单独 context-menu 绑定被统一替换，不应重复绑定
  assert.equal(appJs.includes("$('#context-menu')?.addEventListener('mousedown'"), false)
  // util 只在 mousedown 上 preventDefault，不拦截 click / pointerdown
  const helper = functionBody(utilJs, 'keepFocusOnMousedown')
  assert.ok(helper.includes("node.addEventListener('mousedown'"))
  assert.ok(helper.includes('event.preventDefault()'))
  assert.equal(/addEventListener\('(?:click|pointerdown)'/.test(helper), false)
  assert.equal(helper.includes('stopPropagation'), false)
})

test('保存中外部变更：暂存 → saveChain 结束后重放；deleted 先复核存在性；切文档 / 冲突不误报', () => {
  // 1) 保存进行中先记录 pending，不丢弃事件
  const handle = functionBody(appJs, 'handleExternalFileChange')
  assert.ok(/if \(saveChain\) \{\s*\n\s*rememberPendingFileChange\(payload\)\s*\n\s*return/.test(handle))
  assert.ok(handle.includes('void applyExternalFileChange(payload, doc)'))

  // 2) saveDocument 的 finally：先清空 saveChain，再统一重放 pending
  const save = functionBody(appJs, 'saveDocument')
  const finallyIndex = save.indexOf('.finally(async () => {')
  assert.notEqual(finallyIndex, -1, 'saveChain 应在 finally 中清理并重放')
  const finalizer = save.slice(finallyIndex)
  assert.ok(finalizer.indexOf('saveChain = null') < finalizer.indexOf('await replayPendingFileChange()'))

  // 3) 重放循环：只处理当前文档；切文档 / 关闭文档时 pending 已清空
  const replay = functionBody(appJs, 'replayPendingFileChange')
  assert.ok(replay.includes('while (pendingFileChange && !saveChain)'))
  assert.ok(replay.includes('pendingFileChange = null'))
  assert.ok(replay.includes('applyExternalFileChange(pending, doc, { replayed: true })'))
  assert.ok(functionBody(appJs, 'applyDocument').includes('pendingFileChange = null'))
  assert.ok(functionBody(appJs, 'resetToWelcome').includes('pendingFileChange = null'))

  // 4) 重放 deleted：先 api.pathInfo 复核；仍存在 → 按 changed / 无 version 处理
  const apply = functionBody(appJs, 'applyExternalFileChange')
  assert.ok(apply.includes("kind === 'deleted' && replayed"))
  assert.ok(apply.includes('await api.pathInfo?.(payload.path)'))
  assert.ok(apply.indexOf('api.pathInfo') < apply.indexOf("showFileChangeBar('deleted'"), '存在性复核必须在删除提示条之前')
  assert.ok(apply.includes('if (exists) version = null'), '文件仍存在时按 changed / 无 version 处理')
  assert.ok(apply.includes('resolveExternalChangeAction('))

  // 5) 冲突处理：仅用户明确解决成功后清 pending + 隐藏旧提示条；取消 / 失败保留给重放
  const conflict = functionBody(appJs, 'handleSaveConflict')
  assert.ok(
    conflict.includes('const capturePending = () => ({ pending: pendingFileChange, seq: pendingFileChangeSeq })'),
    '冲突解决前应记录 pending 序号，以区分解决前已存在与解决期间新到的事件'
  )
  assert.ok(
    conflict.includes('if (pendingFileChange === mark.pending && pendingFileChangeSeq === mark.seq)'),
    '只清除解决前已存在的 pending，解决期间新到的事件保留给重放'
  )
  assert.ok(conflict.includes('hideFileChangeBar()'))
  assert.equal((conflict.match(/if \(ok\) settleConflictPending\(mark\)/g) || []).length, 4)
  assert.ok(conflict.includes('await loadFilePath(doc.path, { force: true })'))

  // 6) 另存为成功：当前文档换路径，旧路径 pending / 提示条作废
  const saveAs = functionBody(appJs, 'saveDocumentAs')
  assert.ok(saveAs.includes('pendingFileChange = null'))
  assert.ok(saveAs.includes('hideFileChangeBar()'))

  // 7) 自身保存版本过滤：保存链中间轮次写出的版本不算外部修改
  assert.ok(functionBody(appJs, 'runSaveLoop').includes('rememberSelfWrite(result.version)'))
  assert.ok(functionBody(appJs, 'forceSaveDocument').includes('rememberSelfWrite(result.version)'))
  assert.ok(saveAs.includes('rememberSelfWrite(result.version)'))
  assert.ok(functionBody(appJs, 'rememberSelfWrite').includes('selfWrittenHashes.add(hash)'))
  assert.ok(appJs.includes('const selfWrittenHashes = new Set()'))
  assert.ok(functionBody(appJs, 'rememberPendingFileChange').includes('pendingFileChangeSeq += 1'))
})
