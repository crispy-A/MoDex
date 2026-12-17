/**
 * 渲染层通用辅助函数（纯函数）：
 * - rootsSignature：只有根集合/激活根变化才持久化，展开折叠不写盘
 * - streamRenderInterval：流式回答越长，markdown 全量重解析降频越多
 * - rebasePath：父目录重命名后迁移已打开文档的路径
 * - normalizeOpenFolders / resolveStartupRoots：启动恢复文件夹的运行时判定
 * - keepFocusOnMousedown：应用菜单 / 工具栏入口不抢编辑器焦点
 * - isShortcutAllowedInSettings：设置页模态下的全局快捷键放行规则
 * - resolveExternalChangeAction：外部文件变更（含保存后重放）的处理决策
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  isShortcutAllowedInSettings,
  keepFocusOnMousedown,
  normalizeOpenFolders,
  rebasePath,
  resolveExternalChangeAction,
  resolveStartupRoots,
  rootsSignature,
  streamRenderInterval,
} from '../src/renderer/js/util.js'

test('rootsSignature：根顺序或激活根变化时签名变化', () => {
  const a = rootsSignature(['D:\\notes', 'D:\\work'], 'D:\\notes')
  assert.equal(a, rootsSignature(['D:\\notes', 'D:\\work'], 'D:\\notes'))
  // 展开/折叠不改变根集合，签名必须稳定
  assert.equal(a, rootsSignature(['D:\\notes', 'D:\\work'], 'D:\\notes'))
  // 激活根变化
  assert.notEqual(a, rootsSignature(['D:\\notes', 'D:\\work'], 'D:\\work'))
  // 顺序变化
  assert.notEqual(a, rootsSignature(['D:\\work', 'D:\\notes'], 'D:\\notes'))
  // 大小写与分隔符按 Windows 语义归一
  assert.equal(a, rootsSignature(['d:/notes', 'D:\\work'], 'd:/notes'))
  // 空列表
  assert.equal(rootsSignature([], null), rootsSignature([], null))
})

test('streamRenderInterval：短回答 50ms，长回答自适应降频', () => {
  assert.equal(streamRenderInterval(0), 50)
  assert.equal(streamRenderInterval(19999), 50)
  assert.equal(streamRenderInterval(20000), 120)
  assert.equal(streamRenderInterval(59999), 120)
  assert.equal(streamRenderInterval(60000), 200)
  assert.equal(streamRenderInterval(500000), 200)
  // 非法输入按 0 处理
  assert.equal(streamRenderInterval(undefined), 50)
  assert.equal(streamRenderInterval('abc'), 50)
})

test('rebasePath：父目录改名后迁移其中的文档路径', () => {
  // 目录改名：只替换前缀，剩余层级保留
  assert.equal(rebasePath('D:\\notes\\sub\\a.md', 'D:\\notes', 'D:\\notes2'), 'D:\\notes2\\sub\\a.md')
  // 文件自身改名：整条路径等于旧路径
  assert.equal(rebasePath('D:\\notes\\a.md', 'D:\\notes\\a.md', 'D:\\notes\\b.md'), 'D:\\notes\\b.md')
  // 仅大小写改名
  assert.equal(rebasePath('D:\\notes\\a.md', 'D:\\notes\\a.md', 'D:\\notes\\A.md'), 'D:\\notes\\A.md')
})

test('rebasePath：比较按 Windows 语义，但不改写尾部原始大小写', () => {
  assert.equal(rebasePath('d:\\NOTES\\Sub\\A.md', 'D:\\notes', 'D:\\Archive'), 'D:\\Archive\\Sub\\A.md')
  // 旧前缀自带尾部分隔符
  assert.equal(rebasePath('D:\\notes\\sub\\a.md', 'D:\\notes\\', 'D:\\notes2'), 'D:\\notes2\\sub\\a.md')
  // 目标目录是盘符根
  assert.equal(rebasePath('D:\\notes\\a.md', 'D:\\notes', 'D:\\'), 'D:\\a.md')
})

test('rebasePath：不在被改名目录下的路径返回 null', () => {
  assert.equal(rebasePath('D:\\other\\a.md', 'D:\\notes', 'D:\\archive'), null)
  // 前缀相似但不是同一层目录，不能被误迁移
  assert.equal(rebasePath('D:\\notes2\\b.md', 'D:\\notes', 'D:\\archive'), null)
  // 空输入
  assert.equal(rebasePath('', 'D:\\notes', 'D:\\archive'), null)
  assert.equal(rebasePath('D:\\notes\\a.md', '', 'D:\\archive'), null)
  assert.equal(rebasePath('D:\\notes\\a.md', 'D:\\notes', ''), null)
  assert.equal(rebasePath(null, 'D:\\notes', 'D:\\archive'), null)
})

test('normalizeOpenFolders：绝对路径、去重、上限 12 且不改动输入', () => {
  const input = ['D:\\notes', 'd:\\NOTES', ' D:\\docs ', 'relative\\x', '', null, 'E:/work']
  const snapshot = [...input]
  assert.deepEqual(normalizeOpenFolders(input), ['D:\\notes', 'D:\\docs', 'E:/work'])
  assert.deepEqual(input, snapshot, '不应改动传入数组')
  assert.deepEqual(normalizeOpenFolders(undefined), [])
  assert.deepEqual(normalizeOpenFolders('D:\\notes'), [])
  const many = Array.from({ length: 20 }, (_, index) => `D:\\f${index}`)
  const capped = normalizeOpenFolders(many)
  assert.equal(capped.length, 12)
  assert.equal(capped[11], 'D:\\f11')
})

test('resolveStartupRoots：恢复开启时恢复持久化根并激活 activeFolder', () => {
  const enabled = { restoreFoldersOnStartup: true, openFolders: ['D:\\notes', 'D:\\work'], activeFolder: 'd:\\WORK' }
  // 恢复开启且根非空：恢复优先于命令行 initial.root（与既有启动顺序一致）
  assert.deepEqual(resolveStartupRoots(enabled, 'D:\\cli'), {
    mode: 'restore',
    roots: ['D:\\notes', 'D:\\work'],
    active: 'd:\\WORK',
    initialRoot: null,
  })
  // activeFolder 不在列表中 → 回落第一个根
  const fallback = resolveStartupRoots({ restoreFoldersOnStartup: true, openFolders: ['D:\\notes'], activeFolder: 'D:\\other' })
  assert.equal(fallback.mode, 'restore')
  assert.equal(fallback.active, 'D:\\notes')
  // 未显式关闭视为默认开启（Settings 默认 restoreFoldersOnStartup=true）
  assert.equal(resolveStartupRoots({ openFolders: ['D:\\notes'] }).mode, 'restore')
  // 没有 activeFolder → 第一个根
  assert.equal(resolveStartupRoots({ openFolders: ['D:\\notes'] }).active, 'D:\\notes')
})

test('resolveStartupRoots：关闭恢复且无 initial.root → none（运行时需清空，持久值保留）', () => {
  const settings = {
    restoreFoldersOnStartup: false,
    openFolders: ['D:\\notes', 'D:\\work'],
    activeFolder: 'D:\\notes',
  }
  const snapshot = JSON.parse(JSON.stringify(settings))
  const plan = resolveStartupRoots(settings, null)
  assert.deepEqual(plan, { mode: 'none', roots: [], active: null, initialRoot: null })
  assert.deepEqual(settings, snapshot, '判定不应改动 settings.openFolders / activeFolder 持久值')
})

test('resolveStartupRoots：未恢复根时 initial.root 仍打开', () => {
  // 关闭恢复 + 无持久化根 → 打开命令行目录
  assert.deepEqual(resolveStartupRoots({ restoreFoldersOnStartup: false }, 'D:\\cli'), {
    mode: 'initial',
    roots: [],
    active: null,
    initialRoot: 'D:\\cli',
  })
  // 关闭恢复 + 有持久化根：不恢复持久根，但仍打开命令行目录（持久值保留）
  const plan = resolveStartupRoots(
    { restoreFoldersOnStartup: false, openFolders: ['D:\\notes'] },
    '  D:\\cli  '
  )
  assert.equal(plan.mode, 'initial')
  assert.equal(plan.initialRoot, 'D:\\cli')
  assert.deepEqual(plan.roots, [])
  // 恢复开启但持久化根全非法 → 回退 initial.root
  assert.equal(
    resolveStartupRoots({ restoreFoldersOnStartup: true, openFolders: ['relative', ''] }, 'D:\\cli').mode,
    'initial'
  )
  // initial.root 为空 / 空白 → none
  assert.equal(resolveStartupRoots({ restoreFoldersOnStartup: false }, '   ').mode, 'none')
  assert.equal(resolveStartupRoots({ restoreFoldersOnStartup: false }, undefined).mode, 'none')
  assert.equal(resolveStartupRoots(null, null).mode, 'none')
})

test('isShortcutAllowedInSettings：设置页模态只放行 app:settings', () => {
  assert.equal(isShortcutAllowedInSettings('app:settings'), true)
  for (const action of [
    'file:new',
    'file:open',
    'file:save',
    'file:save-as',
    'file:close',
    'edit:find',
    'view:edit',
    'view:split',
    'view:preview',
    'view:toggle-sidebar',
    'view:theme-toggle',
    'view:zoom-in',
    'ai:toggle',
    'app:settings-shortcuts',
    '',
    null,
    undefined,
  ]) {
    assert.equal(isShortcutAllowedInSettings(action), false, `设置页内不应放行动作：${action}`)
  }
})

/** 最小事件目标替身：只记录 addEventListener 与派发，用于验证焦点保持绑定 */
function createFakeTarget() {
  const listeners = new Map()
  return {
    listeners,
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(handler)
    },
    dispatch(type, event) {
      for (const handler of listeners.get(type) || []) handler(event)
    },
  }
}

test('keepFocusOnMousedown：只阻止 mousedown 默认行为，不阻止冒泡 / click', () => {
  const menu = createFakeTarget()
  const toolbar = createFakeTarget()
  // 无效节点（null / undefined / 无 addEventListener）应被忽略
  keepFocusOnMousedown([menu, toolbar, null, undefined, {}])
  assert.deepEqual([...menu.listeners.keys()], ['mousedown'])
  assert.deepEqual([...toolbar.listeners.keys()], ['mousedown'])

  const event = {
    prevented: 0,
    stopped: 0,
    preventDefault() {
      this.prevented += 1
    },
    stopPropagation() {
      this.stopped += 1
    },
  }
  menu.dispatch('mousedown', event)
  assert.equal(event.prevented, 1, '应阻止 mousedown 默认的焦点转移')
  assert.equal(event.stopped, 0, '不应阻止冒泡（点击外部关闭 / 菜单开关仍依赖 click）')
  // 没绑 click 监听：菜单点击逻辑不受影响
  assert.equal(menu.listeners.has('click'), false)

  // 单个节点也能绑定
  const single = createFakeTarget()
  keepFocusOnMousedown(single)
  const singleEvent = { prevented: 0, preventDefault() { this.prevented += 1 } }
  single.dispatch('mousedown', singleEvent)
  assert.equal(singleEvent.prevented, 1)
})

test('resolveExternalChangeAction：deleted / 重放时存在性复核', () => {
  const clean = { dirty: false, baseVersionHash: 'base' }
  const dirty = { dirty: true, baseVersionHash: 'base' }
  // 普通 deleted（未重放 / 未知存在性）→ 删除提示条
  assert.equal(resolveExternalChangeAction({ kind: 'deleted', version: null }, clean), 'deleted')
  assert.equal(resolveExternalChangeAction({ kind: 'deleted' }, dirty), 'deleted')
  // 重放 deleted 且 pathInfo 确认文件不存在 → 删除提示条
  assert.equal(resolveExternalChangeAction({ kind: 'deleted' }, clean, { exists: false }), 'deleted')
  // 重放 deleted 但文件仍存在（保存已把它重新写出）→ 按 changed / 无 version：干净重载、脏提示条
  assert.equal(resolveExternalChangeAction({ kind: 'deleted' }, clean, { exists: true }), 'reload')
  assert.equal(resolveExternalChangeAction({ kind: 'deleted' }, dirty, { exists: true }), 'changed')
  // 存在性未知（pathInfo 不可用 / 失败）时保守地按删除处理
  assert.equal(resolveExternalChangeAction({ kind: 'deleted' }, clean, { exists: null }), 'deleted')
})

test('resolveExternalChangeAction：自身写入 / 基准版本 / 干净与脏文档', () => {
  const clean = { dirty: false, baseVersionHash: 'base' }
  const dirty = { dirty: true, baseVersionHash: 'base' }
  const external = { hash: 'external' }

  // 与当前基准版本相同：视为自身保存事件，隐藏提示条（即使文档已脏）
  assert.equal(resolveExternalChangeAction({ kind: 'changed', version: { hash: 'base' } }, clean), 'hide')
  assert.equal(resolveExternalChangeAction({ kind: 'changed', version: { hash: 'base' } }, dirty), 'hide')
  // 保存链中间轮次写出的版本（不等于最终 baseVersion）：也不算外部修改
  assert.equal(
    resolveExternalChangeAction(
      { kind: 'changed', version: { hash: 'mid' } },
      clean,
      { selfWrittenHashes: new Set(['mid']) }
    ),
    'hide'
  )
  assert.equal(
    resolveExternalChangeAction(
      { kind: 'changed', version: { hash: 'mid' } },
      dirty,
      { selfWrittenHashes: ['mid'] }
    ),
    'hide'
  )
  // 外部新版本：干净重载、脏提示条
  assert.equal(resolveExternalChangeAction({ kind: 'changed', version: external }, clean), 'reload')
  assert.equal(resolveExternalChangeAction({ kind: 'changed', version: external }, dirty), 'changed')
  // 无 version：直接按是否脏处理
  assert.equal(resolveExternalChangeAction({ kind: 'changed', version: null }, clean), 'reload')
  assert.equal(resolveExternalChangeAction({ kind: 'changed', version: null }, dirty), 'changed')
  // 自身写入集合不误伤其它版本
  assert.equal(
    resolveExternalChangeAction(
      { kind: 'changed', version: external },
      clean,
      { selfWrittenHashes: ['other'] }
    ),
    'reload'
  )
})
