/**
 * 应用级快捷键契约与行为测试：
 * 渲染层 shortcuts.js 与主进程 settings-shortcuts.js 的 action id / 默认组合 / 保留组合必须同源；
 * 组合键解析、覆盖合并、冲突检测与保留键拒绝都要稳定。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import * as renderer from '../src/renderer/js/shortcuts.js'
import mainShortcuts from '../src/main/settings-shortcuts.js'

const event = (key, modifiers = {}) => ({
  key,
  ctrlKey: Boolean(modifiers.ctrl),
  metaKey: Boolean(modifiers.meta),
  altKey: Boolean(modifiers.alt),
  shiftKey: Boolean(modifiers.shift),
})

test('契约：渲染层与主进程的 action / 默认组合 / 保留组合一致', () => {
  assert.deepEqual([...renderer.SHORTCUT_ACTION_IDS], [...mainShortcuts.SHORTCUT_ACTION_IDS])
  assert.deepEqual({ ...renderer.DEFAULT_SHORTCUTS }, { ...mainShortcuts.DEFAULT_SHORTCUTS })
  assert.deepEqual(Object.keys(renderer.RESERVED_SHORTCUTS), [...mainShortcuts.RESERVED_SHORTCUTS])
})

test('组合键规范化：顺序固定、主键大写、必须含 Ctrl/Alt', () => {
  assert.equal(renderer.normalizeCombo('shift+ctrl+t'), 'Ctrl+Shift+T')
  assert.equal(renderer.normalizeCombo('Ctrl + ,'), 'Ctrl+,')
  assert.equal(renderer.normalizeCombo('Alt+F4'), 'Alt+F4')
  assert.equal(renderer.normalizeCombo('Ctrl+Shift+A'), 'Ctrl+Shift+A')
  assert.equal(renderer.normalizeCombo('Ctrl+N+O'), '')
  assert.equal(renderer.normalizeCombo('Shift+T'), '')
  assert.equal(renderer.normalizeCombo('Ctrl+Enter'), '')
  assert.equal(renderer.normalizeCombo(''), '')
  assert.equal(mainShortcuts.normalizeShortcutCombo('ctrl+shift+t'), 'Ctrl+Shift+T')
})

test('键盘事件 → 组合：字母/数字/符号/功能键与忽略项', () => {
  assert.equal(renderer.comboFromEvent(event('s', { ctrl: true })), 'Ctrl+S')
  assert.equal(renderer.comboFromEvent(event('S', { ctrl: true, shift: true })), 'Ctrl+Shift+S')
  assert.equal(renderer.comboFromEvent(event(',', { ctrl: true })), 'Ctrl+,')
  assert.equal(renderer.comboFromEvent(event('=', { ctrl: true })), 'Ctrl+=')
  assert.equal(renderer.comboFromEvent(event('+', { ctrl: true, shift: true })), 'Ctrl+Shift+=')
  assert.equal(renderer.comboFromEvent(event('F5', { ctrl: true })), 'Ctrl+F5')
  assert.equal(renderer.comboFromEvent(event('Control', { ctrl: true })), '')
  assert.equal(renderer.comboFromEvent(event('Escape')), '')
  assert.equal(renderer.comboFromEvent(event('Tab')), '')
  assert.equal(renderer.comboFromEvent(event('s')), '')
  assert.equal(renderer.comboFromEvent(event('s', { shift: true })), '')
})

test('覆盖合并：默认值 + 覆盖，保留键与冲突项被拒绝', () => {
  const overrides = {
    'view:theme-toggle': 'Ctrl+Shift+Y',
    'file:new': 'Ctrl+Z',
    'file:open': 'Ctrl+S',
    'unknown:action': 'Ctrl+U',
  }
  const resolved = renderer.resolveShortcuts(overrides)
  assert.equal(resolved['view:theme-toggle'], 'Ctrl+Shift+Y')
  assert.equal(resolved['file:new'], 'Ctrl+N')
  assert.equal(resolved['file:open'], 'Ctrl+O')
  assert.equal(resolved['file:save'], 'Ctrl+S')
  assert.equal(Object.prototype.hasOwnProperty.call(resolved, 'unknown:action'), false)

  const sanitized = renderer.sanitizeShortcuts(overrides)
  assert.deepEqual(sanitized, { 'view:theme-toggle': 'Ctrl+Shift+Y' })
  assert.deepEqual(mainShortcuts.sanitizeShortcuts(overrides), { 'view:theme-toggle': 'Ctrl+Shift+Y' })
})

test('事件匹配：自定义组合生效，Ctrl+Shift+= 回退匹配 Ctrl+=', () => {
  const resolved = renderer.resolveShortcuts({ 'view:theme-toggle': 'Ctrl+Shift+Y' })
  assert.equal(renderer.resolveShortcutAction(resolved, event('y', { ctrl: true, shift: true })), 'view:theme-toggle')
  assert.equal(renderer.resolveShortcutAction(resolved, event('t', { ctrl: true, shift: true })), '')
  assert.equal(renderer.resolveShortcutAction(resolved, event('s', { ctrl: true })), 'file:save')
  assert.equal(renderer.resolveShortcutAction(resolved, event('=', { ctrl: true })), 'view:zoom-in')
  assert.equal(renderer.resolveShortcutAction(resolved, event('+', { ctrl: true, shift: true })), 'view:zoom-in')
  assert.equal(renderer.resolveShortcutAction(resolved, event(',', { ctrl: true })), 'app:settings')
})

test('冲突检测：保留键 / 其它动作 / 非法组合', () => {
  assert.equal(renderer.findShortcutConflict({}, 'file:new', 'Ctrl+N'), null)
  assert.deepEqual(renderer.findShortcutConflict({}, 'file:new', 'Ctrl+Z'), {
    type: 'reserved',
    label: '编辑器撤销',
  })
  assert.deepEqual(renderer.findShortcutConflict({}, 'file:new', 'Ctrl+S'), {
    type: 'action',
    label: '保存',
  })
  assert.deepEqual(renderer.findShortcutConflict({}, 'file:new', 'Shift+N'), {
    type: 'invalid',
    label: '需要一个包含 Ctrl 或 Alt 的组合键',
  })
})

test('写入覆盖：与默认值相同则删除覆盖；保留 / 冲突组合不写入', () => {
  const overrides = renderer.withShortcutOverride({}, 'view:theme-toggle', 'Ctrl+Shift+Y')
  assert.deepEqual(overrides, { 'view:theme-toggle': 'Ctrl+Shift+Y' })
  assert.deepEqual(renderer.withShortcutOverride(overrides, 'view:theme-toggle', 'Ctrl+Shift+T'), {})
  // 保留键（Ctrl+Z）与其它动作默认键（Ctrl+S）都不应覆盖现有值
  assert.deepEqual(renderer.withShortcutOverride(overrides, 'view:theme-toggle', 'Ctrl+Z'), overrides)
  assert.deepEqual(renderer.withShortcutOverride(overrides, 'view:theme-toggle', 'Ctrl+S'), overrides)
})

test('分组展示：每个分组内的 row 都带最终组合', () => {
  const groups = renderer.shortcutGroups({ 'view:zoom-in': 'Ctrl+Shift+=' })
  assert.ok(groups.length >= 4)
  const all = groups.flatMap((group) => group.rows)
  assert.equal(all.length, renderer.SHORTCUT_ACTIONS.length)
  assert.equal(all.find((row) => row.id === 'view:zoom-in').combo, 'Ctrl+Shift+=')
  assert.equal(all.find((row) => row.id === 'file:new').combo, 'Ctrl+N')
})
