/**
 * 设置备份（导出 / 导入）纯函数测试：
 * 只导出可移植偏好、剔除机器相关字段；导入兼容备份格式与裸 settings 对象，并清洗 shortcuts / 自定义指令。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  SETTINGS_EXPORT_KEYS,
  buildSettingsBackup,
  parseSettingsBackup,
  serializeSettingsBackup,
} from '../src/renderer/js/settings-backup.js'

const settings = {
  theme: 'dark',
  viewMode: 'preview',
  previewStyle: 'github',
  sidebarVisible: false,
  sidebarWidth: 300,
  fontSize: 16,
  restoreFoldersOnStartup: false,
  startupMode: 'last-file',
  editorFont: 'system',
  tabSize: 4,
  wordWrap: false,
  previewSyncScroll: false,
  previewWidth: 'wide',
  aiModel: 'deepseek-v4-pro',
  aiIncludeContext: true,
  aiContextWindow: '256k',
  aiMaxOutputTokens: 16384,
  aiReasoningEffort: 'max',
  shortcuts: { 'view:theme-toggle': 'Ctrl+Shift+Y', 'file:new': 'Ctrl+N' },
  // 机器相关 / 会话相关：不应被导出
  lastFile: 'C:\\notes\\a.md',
  lastFolder: 'C:\\notes',
  openFolders: ['C:\\notes'],
  activeFolder: 'C:\\notes',
  aiPanelMode: 'open',
  aiPanelWidth: 400,
  aiCustomCommands: [{ id: 'x', label: 'x', prompt: 'x', scope: 'none', apply: 'none' }],
}

const commands = [
  { id: 'formal', label: '正式', prompt: '改成正式语气', scope: 'selection', apply: 'replace' },
  { id: 'builtin:polish', label: '伪内置', prompt: 'x', scope: 'none', apply: 'none' },
  { id: 'bad id', label: '非法', prompt: 'x', scope: 'none', apply: 'none' },
]

test('导出：只包含可移植偏好，shortcuts 与自定义指令经过清洗', () => {
  const backup = buildSettingsBackup(settings, commands)
  assert.equal(backup.version, 1)
  assert.equal(backup.kind, 'settings-backup')
  assert.deepEqual(Object.keys(backup.settings).sort(), [...SETTINGS_EXPORT_KEYS].sort())
  for (const excluded of ['lastFile', 'lastFolder', 'openFolders', 'activeFolder', 'aiPanelMode']) {
    assert.equal(Object.prototype.hasOwnProperty.call(backup.settings, excluded), false, `不应导出 ${excluded}`)
  }
  assert.deepEqual(backup.settings.shortcuts, { 'view:theme-toggle': 'Ctrl+Shift+Y' })
  assert.equal(backup.aiCustomCommands.length, 1)
  assert.equal(backup.aiCustomCommands[0].id, 'formal')
})

test('导入：备份格式 roundtrip，裸 settings 对象也兼容（不改指令）', () => {
  const text = serializeSettingsBackup(settings, commands)
  const parsed = parseSettingsBackup(text)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.patch.theme, 'dark')
  assert.equal(parsed.patch.tabSize, 4)
  assert.equal(parsed.patch.previewWidth, 'wide')
  assert.deepEqual(parsed.patch.shortcuts, { 'view:theme-toggle': 'Ctrl+Shift+Y' })
  assert.equal(parsed.commands.length, 1)

  const bare = parseSettingsBackup({ theme: 'light', fontSize: 14, unknown: 'x', lastFile: 'C:\\a.md' })
  assert.equal(bare.ok, true)
  assert.deepEqual(bare.patch, { theme: 'light', fontSize: 14 })
  // 裸 settings 对象没有 aiCustomCommands：commands=null，调用方不得覆盖现有自定义指令
  assert.equal(bare.commands, null)
})

test('导入：非法输入、空对象、null 值处理', () => {
  assert.equal(parseSettingsBackup('{bad json').ok, false)
  assert.equal(parseSettingsBackup('[]').ok, false)
  assert.equal(parseSettingsBackup({}).ok, false)
  assert.equal(parseSettingsBackup({ settings: {} }).ok, false)
  // 显式写了 aiCustomCommands 但不是数组：按「未提供」处理，不能误清空指令
  assert.equal(parseSettingsBackup({ aiCustomCommands: null }).ok, false)
  assert.equal(parseSettingsBackup({ aiCustomCommands: 'bad' }).ok, false)
  const parsed = parseSettingsBackup({
    settings: { theme: null, fontSize: undefined, shortcuts: { 'file:new': 'Ctrl+Z' } },
  })
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.patch, { shortcuts: {} })
  assert.equal(parsed.commands, null)
})

test('导入：自定义指令按契约清洗，不允许伪造内置前缀', () => {
  const parsed = parseSettingsBackup({ aiCustomCommands: commands })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.commands.length, 1)
  assert.equal(parsed.commands[0].id, 'formal')
})

test('导入：未包含 aiCustomCommands 时 commands=null（保留现有指令）', () => {
  // 裸 settings 对象（只有可移植偏好）——最常见的「只改外观」导入
  assert.equal(parseSettingsBackup({ theme: 'light', fontSize: 14 }).commands, null)
  assert.equal(parseSettingsBackup('{"theme":"dark"}').commands, null)
  // 备份格式但缺少 aiCustomCommands 字段（旧导出 / 手工精简）
  const backupWithoutCommands = parseSettingsBackup({ version: 1, settings: { theme: 'dark' } })
  assert.equal(backupWithoutCommands.ok, true)
  assert.deepEqual(backupWithoutCommands.patch, { theme: 'dark' })
  assert.equal(backupWithoutCommands.commands, null)
  // 指令字段不是数组：同样按未提供处理
  const invalidCommands = parseSettingsBackup({ theme: 'dark', aiCustomCommands: 'oops' })
  assert.equal(invalidCommands.ok, true)
  assert.equal(invalidCommands.commands, null)
  assert.equal(
    parseSettingsBackup({ settings: { theme: 'dark', aiCustomCommands: null } }).commands,
    null
  )
})

test('导入：显式 aiCustomCommands 才覆盖指令，空数组表示清空', () => {
  // 只有显式空数组：合法导入（清空自定义指令），而不是「没有可导入的设置项」
  const clear = parseSettingsBackup({ aiCustomCommands: [] })
  assert.equal(clear.ok, true)
  assert.deepEqual(clear.patch, {})
  assert.deepEqual(clear.commands, [])

  // 备份格式顶层数组：覆盖
  const topLevel = parseSettingsBackup({ version: 1, settings: { theme: 'dark' }, aiCustomCommands: commands })
  assert.equal(topLevel.ok, true)
  assert.equal(topLevel.commands.length, 1)
  assert.equal(topLevel.commands[0].id, 'formal')

  // 兼容把 aiCustomCommands 放在 settings 内的导出：同样覆盖，且不进入 patch
  const nested = parseSettingsBackup({ settings: { theme: 'dark', aiCustomCommands: commands } })
  assert.equal(nested.ok, true)
  assert.deepEqual(nested.patch, { theme: 'dark' })
  assert.equal(nested.commands.length, 1)
  assert.equal(nested.commands[0].id, 'formal')

  // 顶层显式空数组优先于 settings 内的指令：按顶层清空
  const topWins = parseSettingsBackup({
    settings: { theme: 'dark', aiCustomCommands: commands },
    aiCustomCommands: [],
  })
  assert.equal(topWins.ok, true)
  assert.deepEqual(topWins.patch, { theme: 'dark' })
  assert.deepEqual(topWins.commands, [])
})

test('导出格式不变：始终包含顶层 aiCustomCommands（空数组也是显式覆盖语义）', () => {
  const backup = buildSettingsBackup({ theme: 'light' }, [])
  assert.equal(backup.version, 1)
  assert.equal(backup.kind, 'settings-backup')
  assert.equal(Object.prototype.hasOwnProperty.call(backup.settings, 'aiCustomCommands'), false)
  assert.deepEqual(backup.aiCustomCommands, [])
  const parsed = parseSettingsBackup(backup)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.patch.theme, 'light')
  assert.deepEqual(parsed.patch.shortcuts, {})
  assert.deepEqual(parsed.commands, [])
})

test('导入后的 patch 键必须在允许列表内（防御未来的原型污染键）', () => {
  const parsed = parseSettingsBackup({ settings: { __proto__: { polluted: true }, theme: 'dark' } })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.patch.theme, 'dark')
  assert.equal(Object.prototype.hasOwnProperty.call(parsed.patch, 'polluted'), false)
  assert.equal({}.polluted, undefined)
})
