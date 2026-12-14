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

test('导入：备份格式 roundtrip，裸 settings 对象也兼容', () => {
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
  assert.deepEqual(bare.commands, [])
})

test('导入：非法输入、空对象、null 值处理', () => {
  assert.equal(parseSettingsBackup('{bad json').ok, false)
  assert.equal(parseSettingsBackup('[]').ok, false)
  assert.equal(parseSettingsBackup({}).ok, false)
  assert.equal(parseSettingsBackup({ settings: {} }).ok, false)
  const parsed = parseSettingsBackup({
    settings: { theme: null, fontSize: undefined, shortcuts: { 'file:new': 'Ctrl+Z' } },
  })
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.patch, { shortcuts: {} })
})

test('导入：自定义指令按契约清洗，不允许伪造内置前缀', () => {
  const parsed = parseSettingsBackup({ aiCustomCommands: commands })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.commands.length, 1)
  assert.equal(parsed.commands[0].id, 'formal')
})

test('导入后的 patch 键必须在允许列表内（防御未来的原型污染键）', () => {
  const parsed = parseSettingsBackup({ settings: { __proto__: { polluted: true }, theme: 'dark' } })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.patch.theme, 'dark')
  assert.equal(Object.prototype.hasOwnProperty.call(parsed.patch, 'polluted'), false)
  assert.equal({}.polluted, undefined)
})
