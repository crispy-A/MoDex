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
 * 自定义指令的覆盖语义（避免导入裸 settings 时误清空现有指令）：
 * - 来源显式提供 `aiCustomCommands`（顶层备份字段或 settings 内）且为数组 → 返回清洗后的数组；
 *   空数组表示「清空指令」；
 * - 来源未提供该字段（典型：裸 settings 对象）或格式不是数组 → 返回 null，表示保留现有指令。
 * @returns {{ ok: true, patch: object, commands: object[] | null } | { ok: false, error: string }}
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
  const commands = readBackupCommands(raw, source)
  if (!Object.keys(patch).length && commands === null) return { ok: false, error: '没有可导入的设置项' }
  return { ok: true, patch, commands }
}

/**
 * 读取备份里显式提供的自定义指令：
 * - 顶层 `aiCustomCommands`（备份格式）优先，其次 `settings.aiCustomCommands`（兼容把指令放进 settings 的导出）；
 * - 只有显式提供且为数组时才返回清洗结果（空数组 = 清空），否则返回 null（不改现有指令）。
 */
function readBackupCommands(raw, source) {
  if (Object.prototype.hasOwnProperty.call(raw, 'aiCustomCommands') && Array.isArray(raw.aiCustomCommands)) {
    return sanitizeCustomCommands(raw.aiCustomCommands)
  }
  if (
    source !== raw &&
    Object.prototype.hasOwnProperty.call(source, 'aiCustomCommands') &&
    Array.isArray(source.aiCustomCommands)
  ) {
    return sanitizeCustomCommands(source.aiCustomCommands)
  }
  return null
}
