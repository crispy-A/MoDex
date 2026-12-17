'use strict'

/**
 * 设置 · 快捷键覆盖清洗（主进程侧，纯函数）。
 *
 * 渲染层 src/renderer/js/shortcuts.js 提供默认快捷键表与录制 UI；
 * 两侧的 action id、默认组合与保留组合由 tests/shortcuts.test.mjs 对拍，避免漂移。
 *
 * 存储结构（settings.shortcuts）：只保存「与默认值不同」的用户覆盖，
 *   { "view:theme-toggle": "Ctrl+Shift+Y" }
 * 主进程负责：action id 白名单、组合键规范化、去重、保留快捷键拒绝。
 */

/** 可自定义的应用级动作（与渲染层 SHORTCUT_ACTIONS 的 id 一一对应） */
const SHORTCUT_ACTION_IDS = Object.freeze([
  'file:new',
  'file:open',
  'file:save',
  'file:save-as',
  'file:close',
  'edit:find',
  'view:edit',
  'view:split',
  'view:preview',
  'view:live',
  'view:toggle-sidebar',
  'view:theme-toggle',
  'view:zoom-in',
  'view:zoom-out',
  'view:zoom-reset',
  'ai:toggle',
  'app:settings',
])

/** 默认快捷键（渲染层 shortcuts.js 同源；契约测试对拍） */
const DEFAULT_SHORTCUTS = Object.freeze({
  'file:new': 'Ctrl+N',
  'file:open': 'Ctrl+O',
  'file:save': 'Ctrl+S',
  'file:save-as': 'Ctrl+Shift+S',
  'file:close': 'Ctrl+W',
  'edit:find': 'Ctrl+F',
  'view:edit': 'Ctrl+1',
  'view:split': 'Ctrl+2',
  'view:preview': 'Ctrl+3',
  'view:live': 'Ctrl+4',
  'view:toggle-sidebar': 'Ctrl+Shift+E',
  'view:theme-toggle': 'Ctrl+Shift+T',
  'view:zoom-in': 'Ctrl+=',
  'view:zoom-out': 'Ctrl+-',
  'view:zoom-reset': 'Ctrl+0',
  'ai:toggle': 'Ctrl+Shift+A',
  'app:settings': 'Ctrl+,',
})

/** 编辑器内部固有键位：不允许被设置页占用（否则会破坏编辑体验） */
const RESERVED_SHORTCUTS = Object.freeze([
  'Ctrl+Z',
  'Ctrl+Y',
  'Ctrl+Shift+Z',
  'Ctrl+X',
  'Ctrl+C',
  'Ctrl+V',
  'Ctrl+A',
  'Ctrl+B',
  'Ctrl+I',
  'Ctrl+K',
  'Ctrl+`',
])

const KEY_PATTERN = /^(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|[,.;/\[\]\\'=`-])$/

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 规范化单个组合键字符串：修饰键顺序固定 Ctrl → Alt → Shift，主键大写；
 * 必须包含 Ctrl 或 Alt，且只允许一个主键。非法返回 ''。
 */
function normalizeShortcutCombo(value) {
  if (typeof value !== 'string') return ''
  const parts = value.split('+').map((part) => part.trim()).filter(Boolean)
  if (!parts.length) return ''
  const modifiers = new Set()
  let key = ''
  for (const part of parts) {
    const lower = part.toLowerCase()
    if (lower === 'ctrl' || lower === 'control' || lower === 'cmd' || lower === 'meta') modifiers.add('Ctrl')
    else if (lower === 'alt' || lower === 'option') modifiers.add('Alt')
    else if (lower === 'shift') modifiers.add('Shift')
    else if (!key) key = part.length === 1 ? part.toUpperCase() : part.toUpperCase()
    else return ''
  }
  if (!key) return ''
  if (!modifiers.has('Ctrl') && !modifiers.has('Alt')) return ''
  if (!KEY_PATTERN.test(key)) return ''
  const ordered = ['Ctrl', 'Alt', 'Shift'].filter((modifier) => modifiers.has(modifier))
  return [...ordered, key].join('+')
}

/**
 * 清洗用户快捷键覆盖：
 * - 未知 action id / 非法组合键丢弃；
 * - 规范化后的组合与默认值相同则不存（保持 settings 精简）；
 * - 与保留快捷键、其它动作组合冲突的覆盖丢弃（保留默认，避免歧义）。
 */
function sanitizeShortcuts(raw) {
  if (!isPlainObject(raw)) return {}
  const resolved = { ...DEFAULT_SHORTCUTS }
  const overrides = {}
  for (const [id, value] of Object.entries(raw)) {
    if (!SHORTCUT_ACTION_IDS.includes(id)) continue
    const combo = normalizeShortcutCombo(value)
    if (!combo) continue
    if (RESERVED_SHORTCUTS.includes(combo)) continue
    if (DEFAULT_SHORTCUTS[id] === combo) continue
    const conflict = Object.entries(resolved).some(([otherId, otherCombo]) => otherId !== id && otherCombo === combo)
    if (conflict) continue
    resolved[id] = combo
    overrides[id] = combo
  }
  return overrides
}

module.exports = {
  SHORTCUT_ACTION_IDS,
  DEFAULT_SHORTCUTS,
  RESERVED_SHORTCUTS,
  normalizeShortcutCombo,
  sanitizeShortcuts,
}
