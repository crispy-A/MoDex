/**
 * MoDex · 应用级快捷键（纯函数，可单测）
 *
 * 负责：默认快捷键表、键盘事件 → 规范化组合、用户覆盖合并、冲突检测。
 * 主进程 src/main/settings-shortcuts.js 保存同源的 action id / 默认组合 / 保留组合，
 * tests/shortcuts.test.mjs 对拍两侧，避免漂移。
 *
 * 可自定义范围：应用级动作（文件 / 查找 / 视图 / 缩放 / AI / 设置）。
 * 编辑器内部键位（Ctrl+B/I/K、Ctrl+Z/Y/X/C/V/A、Tab、Enter 等）不参与自定义。
 */

export const SHORTCUT_ACTIONS = Object.freeze([
  { id: 'file:new', label: '新建文档', group: '文件', combo: 'Ctrl+N' },
  { id: 'file:open', label: '打开文件', group: '文件', combo: 'Ctrl+O' },
  { id: 'file:save', label: '保存', group: '文件', combo: 'Ctrl+S' },
  { id: 'file:save-as', label: '另存为', group: '文件', combo: 'Ctrl+Shift+S' },
  { id: 'file:close', label: '关闭文档', group: '文件', combo: 'Ctrl+W' },
  { id: 'edit:find', label: '查找', group: '编辑', combo: 'Ctrl+F' },
  { id: 'view:edit', label: '编辑视图', group: '视图', combo: 'Ctrl+1' },
  { id: 'view:split', label: '分栏视图', group: '视图', combo: 'Ctrl+2' },
  { id: 'view:preview', label: '预览视图', group: '视图', combo: 'Ctrl+3' },
  { id: 'view:live', label: '实时渲染视图', group: '视图', combo: 'Ctrl+4' },
  { id: 'view:toggle-sidebar', label: '显示 / 隐藏侧栏', group: '视图', combo: 'Ctrl+Shift+E' },
  { id: 'view:theme-toggle', label: '切换浅色 / 深色主题', group: '视图', combo: 'Ctrl+Shift+T' },
  { id: 'view:zoom-in', label: '放大字号', group: '视图', combo: 'Ctrl+=' },
  { id: 'view:zoom-out', label: '缩小字号', group: '视图', combo: 'Ctrl+-' },
  { id: 'view:zoom-reset', label: '重置字号', group: '视图', combo: 'Ctrl+0' },
  { id: 'ai:toggle', label: '打开 / 收起 AI 助手', group: 'AI 与设置', combo: 'Ctrl+Shift+A' },
  { id: 'app:settings', label: '打开设置', group: 'AI 与设置', combo: 'Ctrl+,' },
])

export const SHORTCUT_ACTION_IDS = Object.freeze(SHORTCUT_ACTIONS.map((action) => action.id))

export const DEFAULT_SHORTCUTS = Object.freeze(
  Object.fromEntries(SHORTCUT_ACTIONS.map((action) => [action.id, action.combo]))
)

/** 编辑器内部固有键位：设置页不允许覆盖（与主进程保留列表同源） */
export const RESERVED_SHORTCUTS = Object.freeze({
  'Ctrl+Z': '编辑器撤销',
  'Ctrl+Y': '编辑器重做',
  'Ctrl+Shift+Z': '编辑器重做',
  'Ctrl+X': '剪切',
  'Ctrl+C': '复制',
  'Ctrl+V': '粘贴',
  'Ctrl+A': '全选',
  'Ctrl+B': '加粗（编辑器内）',
  'Ctrl+I': '斜体（编辑器内）',
  'Ctrl+K': '插入链接（编辑器内）',
  'Ctrl+`': '行内代码（编辑器内）',
})

const KEY_PATTERN = /^(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|[,.;/\[\]\\'=`-])$/
const SHIFTED_PUNCTUATION_ALIASES = Object.freeze({
  '+': '=',
  _: '-',
  ')': '0',
  '!': '1',
  '@': '2',
  '#': '3',
  $: '4',
  '%': '5',
  '^': '6',
  '&': '7',
  '*': '8',
  '(': '9',
})

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 组合键规范化：修饰键顺序 Ctrl → Alt → Shift，主键大写；必须含 Ctrl 或 Alt */
export function normalizeCombo(value) {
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
    else if (!key) key = part.toUpperCase()
    else return ''
  }
  if (!key) return ''
  if (!modifiers.has('Ctrl') && !modifiers.has('Alt')) return ''
  if (!KEY_PATTERN.test(key)) return ''
  const ordered = ['Ctrl', 'Alt', 'Shift'].filter((modifier) => modifiers.has(modifier))
  return [...ordered, key].join('+')
}

/**
 * 把键盘事件转成规范化组合；纯修饰键、Esc/Tab/Enter/空格、无 Ctrl/Alt 的按键返回 ''。
 * 录制与匹配共用该函数，保证两侧一致。
 */
export function comboFromEvent(event) {
  if (!event) return ''
  const raw = String(event.key || '')
  if (!raw) return ''
  if (['Control', 'Alt', 'Shift', 'Meta', 'CapsLock', 'Escape', 'Tab', 'Enter', ' '].includes(raw)) return ''
  const modifiers = []
  if (event.ctrlKey || event.metaKey) modifiers.push('Ctrl')
  if (event.altKey) modifiers.push('Alt')
  if (event.shiftKey) modifiers.push('Shift')
  if (!modifiers.includes('Ctrl') && !modifiers.includes('Alt')) return ''
  let key = raw
  if (SHIFTED_PUNCTUATION_ALIASES[raw]) key = SHIFTED_PUNCTUATION_ALIASES[raw]
  else if (/^F(?:[1-9]|1[0-2])$/i.test(raw)) key = raw.toUpperCase()
  else if (raw.length === 1) key = raw.toUpperCase()
  else return ''
  return normalizeCombo([...modifiers, key].join('+'))
}

/** 用户覆盖清洗：只保留已知 action 的合法、非保留、无冲突组合（与主进程同规则） */
export function sanitizeShortcuts(overrides) {
  const source = isPlainObject(overrides) ? overrides : {}
  const result = {}
  const resolved = { ...DEFAULT_SHORTCUTS }
  for (const action of SHORTCUT_ACTIONS) {
    if (!Object.prototype.hasOwnProperty.call(source, action.id)) continue
    const combo = normalizeCombo(source[action.id])
    if (!combo) continue
    if (RESERVED_SHORTCUTS[combo]) continue
    if (combo === action.combo) continue
    const conflict = Object.entries(resolved).some(
      ([otherId, otherCombo]) => otherId !== action.id && otherCombo === combo
    )
    if (conflict) continue
    resolved[action.id] = combo
    result[action.id] = combo
  }
  return result
}

/** 合并默认值 + 用户覆盖，得到最终 action → combo 映射（冲突时默认值优先） */
export function resolveShortcuts(overrides) {
  const resolved = { ...DEFAULT_SHORTCUTS }
  const used = new Set(Object.values(resolved))
  for (const [id, value] of Object.entries(sanitizeShortcuts(overrides))) {
    if (!Object.prototype.hasOwnProperty.call(resolved, id)) continue
    const combo = normalizeCombo(value)
    if (!combo || RESERVED_SHORTCUTS[combo]) continue
    if (used.has(combo) && resolved[id] !== combo) continue
    used.delete(resolved[id])
    resolved[id] = combo
    used.add(combo)
  }
  return resolved
}

/** 根据键盘事件 → action id（找不到返回 ''）；Ctrl+Shift+= 等别名回退到 Ctrl+= */
export function resolveShortcutAction(shortcuts, event) {
  const map = shortcuts || resolveShortcuts({})
  const combo = comboFromEvent(event)
  if (!combo) return ''
  const exact = Object.entries(map).find(([, value]) => value === combo)
  if (exact) return exact[0]
  if (event && event.shiftKey && SHIFTED_PUNCTUATION_ALIASES[String(event.key || '')]) {
    const fallback = comboFromEvent({ ...event, shiftKey: false })
    if (fallback) {
      const alias = Object.entries(map).find(([, value]) => value === fallback)
      if (alias) return alias[0]
    }
  }
  return ''
}

/** 为「快捷键方案」提供全部展示行（按分组顺序） */
export function shortcutGroups(shortcuts) {
  const map = shortcuts || resolveShortcuts({})
  const groups = []
  const index = new Map()
  for (const action of SHORTCUT_ACTIONS) {
    if (!index.has(action.group)) {
      index.set(action.group, { group: action.group, rows: [] })
      groups.push(index.get(action.group))
    }
    index.get(action.group).rows.push({ ...action, combo: map[action.id] || action.combo })
  }
  return groups
}

/**
 * 检查把 actionId 设为 combo 是否会冲突。
 * @returns {null | { type: 'invalid'|'reserved'|'action', label: string }}
 */
export function findShortcutConflict(overrides, actionId, combo) {
  const normalized = normalizeCombo(combo)
  if (!normalized) return { type: 'invalid', label: '需要一个包含 Ctrl 或 Alt 的组合键' }
  if (RESERVED_SHORTCUTS[normalized]) return { type: 'reserved', label: RESERVED_SHORTCUTS[normalized] }
  const merged = resolveShortcuts({ ...sanitizeShortcuts(overrides), [actionId]: normalized })
  if (merged[actionId] === normalized) return null
  const otherId = Object.keys(merged).find((id) => id !== actionId && merged[id] === normalized)
  const other = SHORTCUT_ACTIONS.find((action) => action.id === otherId)
  return { type: 'action', label: other ? other.label : '其它动作' }
}

/** 写入一条覆盖：与默认值相同则删除该覆盖；非法 / 保留 / 冲突组合不写入 */
export function withShortcutOverride(overrides, actionId, combo) {
  const next = { ...sanitizeShortcuts(overrides) }
  const normalized = normalizeCombo(combo)
  if (!normalized || DEFAULT_SHORTCUTS[actionId] === normalized) {
    delete next[actionId]
    return next
  }
  if (RESERVED_SHORTCUTS[normalized]) return next
  if (findShortcutConflict(next, actionId, normalized)) return next
  next[actionId] = normalized
  return next
}
