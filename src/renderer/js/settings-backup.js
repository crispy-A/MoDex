/**
 * 设置备份（纯函数，可单测）
 *
 * 导出/导入「可移植的用户偏好」：外观、编辑器、预览、AI 生成参数、快捷键覆盖与自定义指令。
 * 不包含：API Key、会话、最近打开列表、已打开文件夹、窗口位置（机器相关或敏感）。
 * 导入结果仍由主进程 `api.saveSettings` 按 Settings 契约清洗。
 */

import { sanitizeCustomCommands } from './ai-commands.js'
import { sanitizeShortcuts } from './shortcuts.js'

export const SETTINGS_BACKUP_VERSION = 1

/** 允许导出的 Settings 字段（刻意排除机器相关 / 会话相关字段） */
export const SETTINGS_EXPORT_KEYS = Object.freeze([
  'theme',
  'viewMode',
  'previewStyle',
  'sidebarVisible',
  'sidebarWidth',
  'fontSize',
  'restoreFoldersOnStartup',
  'startupMode',
  'editorFont',
  'tabSize',
  'wordWrap',
  'previewSyncScroll',
  'previewWidth',
  'aiModel',
  'aiIncludeContext',
  'aiContextWindow',
  'aiMaxOutputTokens',
  'aiReasoningEffort',
  'shortcuts',
])

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 生成可导出的设置对象（可 JSON.stringify） */
export function buildSettingsBackup(settings, customCommands) {
  const source = isPlainObject(settings) ? settings : {}
  const exported = {}
  for (const key of SETTINGS_EXPORT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(source, key)) exported[key] = source[key]
  }
  exported.shortcuts = sanitizeShortcuts(source.shortcuts)
  return {
    version: SETTINGS_BACKUP_VERSION,
    app: 'MoDex',
    kind: 'settings-backup',
    settings: exported,
    aiCustomCommands: sanitizeCustomCommands(customCommands),
  }
}

export function serializeSettingsBackup(settings, customCommands) {
  return JSON.stringify(buildSettingsBackup(settings, customCommands), null, 2)
}

/**
 * 解析导入文本（JSON 字符串或已解析对象）。
 * 兼容 `{ version, settings, aiCustomCommands }` 与裸 settings 对象两种格式。
 * @returns {{ ok: true, patch: object, commands: object[] } | { ok: false, error: string }}
 */
export function parseSettingsBackup(input) {
  let raw = input
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input)
    } catch {
      return { ok: false, error: 'JSON 解析失败' }
    }
  }
  if (!isPlainObject(raw)) return { ok: false, error: '格式不正确：应为设置备份 JSON 对象' }

  const source = isPlainObject(raw.settings) ? raw.settings : raw
  const patch = {}
  for (const key of SETTINGS_EXPORT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue
    if (source[key] === undefined || source[key] === null) continue
    patch[key] = source[key]
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'shortcuts')) {
    patch.shortcuts = sanitizeShortcuts(patch.shortcuts)
  }
  const commands = sanitizeCustomCommands(
    Array.isArray(raw.aiCustomCommands) ? raw.aiCustomCommands : Array.isArray(source.aiCustomCommands) ? source.aiCustomCommands : []
  )
  if (!Object.keys(patch).length && !commands.length) return { ok: false, error: '没有可导入的设置项' }
  return { ok: true, patch, commands }
}
