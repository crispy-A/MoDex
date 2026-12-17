'use strict'

/**
 * 应用状态存储：settings + 最近打开列表 + 窗口位置，持久化到 userData/state.json。
 * 纯 Node 实现，便于单元测试；写入采用「临时文件 + 重命名」保证原子性。
 */
const fs = require('node:fs')
const path = require('node:path')

const THEMES = ['system', 'light', 'dark']
const VIEW_MODES = ['edit', 'split', 'preview', 'live']
const PREVIEW_STYLES = ['codex', 'github', 'vue', 'notion', 'feishu', 'tailwind', 'serif']
const AI_MODELS = ['deepseek-flash', 'deepseek-v4-pro']
const AI_PANEL_MODES = ['closed', 'open', 'rail']
const {
  CONTEXT_WINDOW_IDS: AI_CONTEXT_WINDOWS,
  REASONING_EFFORTS: AI_REASONING_EFFORTS,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_REASONING_EFFORT,
  DEFAULT_MAX_OUTPUT_TOKENS,
  MIN_OUTPUT_TOKENS,
  MAX_OUTPUT_TOKENS,
} = require('./ai/ai-options.js')
const { MAX_CUSTOM_COMMANDS, sanitizeCustomCommands } = require('./ai/ai-commands.js')
const { sanitizeShortcuts } = require('./settings-shortcuts.js')
const MAX_RECENT = 10
const MAX_OPEN_FOLDERS = 12
const STARTUP_MODES = ['welcome', 'last-file']
const EDITOR_FONTS = ['mono', 'system']
const TAB_SIZES = [2, 4]
const PREVIEW_WIDTHS = ['comfortable', 'wide', 'full']

const NUMERIC_LIMITS = {
  sidebarWidth: { min: 180, max: 520, fallback: 260 },
  fontSize: { min: 12, max: 24, fallback: 15 },
  aiPanelWidth: { min: 320, max: 560, fallback: 360 },
  // DeepSeek 官方单次输出上限 384K token（deepseek-flash / deepseek-v4-pro 一致）
  aiMaxOutputTokens: { min: MIN_OUTPUT_TOKENS, max: MAX_OUTPUT_TOKENS, fallback: DEFAULT_MAX_OUTPUT_TOKENS },
}

const DEFAULT_SETTINGS = Object.freeze({
  theme: 'system',
  viewMode: 'split',
  sidebarVisible: true,
  sidebarWidth: 260,
  fontSize: 15,
  autoSave: false,
  lastFolder: null,
  lastFile: null,
  openFolders: Object.freeze([]),
  activeFolder: null,
  previewStyle: 'codex',
  aiPanelMode: 'closed',
  aiPanelWidth: 360,
  aiModel: 'deepseek-flash',
  aiIncludeContext: false,
  aiContextWindow: DEFAULT_CONTEXT_WINDOW,
  aiMaxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
  aiReasoningEffort: DEFAULT_REASONING_EFFORT,
  // 用户自定义 AI 指令（内置指令由代码提供，不入设置）；结构见 docs/AI-PANEL-SPEC.md §3.11
  aiCustomCommands: Object.freeze([]),
  // P1：启动 / 编辑器 / 预览偏好（渲染层与主进程同源，见 docs/SETTINGS-PROPOSAL.md §8）
  restoreFoldersOnStartup: true,
  startupMode: 'welcome',
  editorFont: 'mono',
  tabSize: 2,
  wordWrap: true,
  previewSyncScroll: true,
  previewWidth: 'comfortable',
  // P2：应用级快捷键覆盖（只保存与默认值不同的项）；清洗见 settings-shortcuts.js
  shortcuts: Object.freeze({}),
})

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function clampNumber(value, { min, max, fallback }) {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(max, Math.max(min, Math.round(num)))
}

function normalizeOptionalPath(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || !path.isAbsolute(trimmed)) return null
  return path.normalize(trimmed)
}

/** 已打开文件夹列表清洗：绝对路径、去重（Windows 大小写不敏感）、上限 12、保持顺序 */
function normalizeOpenFolders(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const result = []
  for (const value of list) {
    const normalized = normalizeOptionalPath(value)
    if (!normalized) continue
    const key = normalized.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(normalized)
    if (result.length >= MAX_OPEN_FOLDERS) break
  }
  return result
}

/** 把任意输入清洗为合法 settings（未知字段忽略，越界值回落） */
function sanitizeSettings(raw) {
  const input = isPlainObject(raw) ? raw : {}
  const openFolders = normalizeOpenFolders(input.openFolders)
  const activeCandidate = normalizeOptionalPath(input.activeFolder)
  const activeFolder =
    activeCandidate && openFolders.some((folder) => folder.toLowerCase() === activeCandidate.toLowerCase())
      ? openFolders.find((folder) => folder.toLowerCase() === activeCandidate.toLowerCase()) || null
      : null
  return {
    theme: THEMES.includes(input.theme) ? input.theme : DEFAULT_SETTINGS.theme,
    viewMode: VIEW_MODES.includes(input.viewMode) ? input.viewMode : DEFAULT_SETTINGS.viewMode,
    sidebarVisible: typeof input.sidebarVisible === 'boolean' ? input.sidebarVisible : DEFAULT_SETTINGS.sidebarVisible,
    sidebarWidth: clampNumber(input.sidebarWidth, NUMERIC_LIMITS.sidebarWidth),
    fontSize: clampNumber(input.fontSize, NUMERIC_LIMITS.fontSize),
    autoSave: typeof input.autoSave === 'boolean' ? input.autoSave : DEFAULT_SETTINGS.autoSave,
    lastFolder: normalizeOptionalPath(input.lastFolder),
    lastFile: normalizeOptionalPath(input.lastFile),
    openFolders,
    activeFolder,
    previewStyle: PREVIEW_STYLES.includes(input.previewStyle) ? input.previewStyle : DEFAULT_SETTINGS.previewStyle,
    aiPanelMode: AI_PANEL_MODES.includes(input.aiPanelMode) ? input.aiPanelMode : DEFAULT_SETTINGS.aiPanelMode,
    aiPanelWidth: clampNumber(input.aiPanelWidth, NUMERIC_LIMITS.aiPanelWidth),
    aiModel: AI_MODELS.includes(input.aiModel) ? input.aiModel : DEFAULT_SETTINGS.aiModel,
    aiIncludeContext:
      typeof input.aiIncludeContext === 'boolean' ? input.aiIncludeContext : DEFAULT_SETTINGS.aiIncludeContext,
    aiContextWindow: AI_CONTEXT_WINDOWS.includes(input.aiContextWindow)
      ? input.aiContextWindow
      : DEFAULT_SETTINGS.aiContextWindow,
    aiMaxOutputTokens: clampNumber(input.aiMaxOutputTokens, NUMERIC_LIMITS.aiMaxOutputTokens),
    aiReasoningEffort: AI_REASONING_EFFORTS.includes(input.aiReasoningEffort)
      ? input.aiReasoningEffort
      : DEFAULT_SETTINGS.aiReasoningEffort,
    aiCustomCommands: sanitizeCustomCommands(input.aiCustomCommands),
    restoreFoldersOnStartup:
      typeof input.restoreFoldersOnStartup === 'boolean'
        ? input.restoreFoldersOnStartup
        : DEFAULT_SETTINGS.restoreFoldersOnStartup,
    startupMode: STARTUP_MODES.includes(input.startupMode) ? input.startupMode : DEFAULT_SETTINGS.startupMode,
    editorFont: EDITOR_FONTS.includes(input.editorFont) ? input.editorFont : DEFAULT_SETTINGS.editorFont,
    tabSize: TAB_SIZES.includes(Number(input.tabSize)) ? Number(input.tabSize) : DEFAULT_SETTINGS.tabSize,
    wordWrap: typeof input.wordWrap === 'boolean' ? input.wordWrap : DEFAULT_SETTINGS.wordWrap,
    previewSyncScroll:
      typeof input.previewSyncScroll === 'boolean' ? input.previewSyncScroll : DEFAULT_SETTINGS.previewSyncScroll,
    previewWidth: PREVIEW_WIDTHS.includes(input.previewWidth) ? input.previewWidth : DEFAULT_SETTINGS.previewWidth,
    shortcuts: sanitizeShortcuts(input.shortcuts),
  }
}

/**
 * 把 item 从 from 之下迁移到 to 之下。
 * 重命名的既可能是文件自身，也可能是**父目录**：后者必须按前缀迁移其下的全部条目，
 * 否则最近列表会继续指向已经不存在的旧路径。不位于 from 之内返回 null。
 */
function remapPath(item, from, to) {
  const lowerItem = item.toLowerCase()
  const lowerFrom = from.toLowerCase()
  if (lowerItem === lowerFrom) return to
  const boundary = lowerFrom.endsWith('\\') ? lowerFrom : `${lowerFrom}\\`
  if (!lowerItem.startsWith(boundary)) return null
  const suffix = item.slice(boundary.length)
  if (!suffix) return to
  const base = to.endsWith('\\') ? to.slice(0, -1) : to
  return `${base}\\${suffix}`
}

/** 合并 settings 补丁：先与基准值合并，再整体清洗 */
function applySettingsPatch(base, patch) {
  const merged = { ...sanitizeSettings(base), ...(isPlainObject(patch) ? patch : {}) }
  return sanitizeSettings(merged)
}

/** 最近列表清洗：绝对路径、去重（Windows 大小写不敏感）、上限 10 条 */
function normalizeRecentList(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const result = []
  for (const value of list) {
    const normalized = normalizeOptionalPath(value)
    if (!normalized) continue
    const key = normalized.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(normalized)
    if (result.length >= MAX_RECENT) break
  }
  return result
}

/** 最近列表新增一条（最近在前） */
function pushRecent(list, targetPath) {
  const normalized = normalizeOptionalPath(targetPath)
  if (!normalized) return normalizeRecentList(list)
  return normalizeRecentList([normalized, ...(Array.isArray(list) ? list : [])])
}

function defaultState() {
  return {
    settings: { ...DEFAULT_SETTINGS },
    recentFiles: [],
    recentFolders: [],
    window: null,
  }
}

function sanitizeState(raw) {
  const input = isPlainObject(raw) ? raw : {}
  const windowState = isPlainObject(input.window)
    ? {
        width: clampNumber(input.window.width, { min: 900, max: 10000, fallback: 1280 }),
        height: clampNumber(input.window.height, { min: 600, max: 10000, fallback: 800 }),
        x: Number.isInteger(input.window.x) ? input.window.x : null,
        y: Number.isInteger(input.window.y) ? input.window.y : null,
        maximized: Boolean(input.window.maximized),
      }
    : null
  return {
    settings: sanitizeSettings(input.settings),
    recentFiles: normalizeRecentList(input.recentFiles),
    recentFolders: normalizeRecentList(input.recentFolders),
    window: windowState,
  }
}

class StateStore {
  constructor(filePath) {
    this.filePath = filePath
    this.state = defaultState()
    this.loaded = false
  }

  /** 读取状态文件；不存在或损坏时回落到默认值（不抛错） */
  load() {
    try {
      const text = fs.readFileSync(this.filePath, 'utf8')
      this.state = sanitizeState(JSON.parse(text))
    } catch (err) {
      if (err && err.code !== 'ENOENT') console.warn('[state-store] 读取状态失败，使用默认值：', err.message)
      this.state = defaultState()
    }
    this.loaded = true
    return this.state
  }

  getSettings() {
    return { ...this.state.settings }
  }

  getRecentFiles() {
    return [...this.state.recentFiles]
  }

  getRecentFolders() {
    return [...this.state.recentFolders]
  }

  getWindowState() {
    return this.state.window ? { ...this.state.window } : null
  }

  setWindowState(state) {
    if (!isPlainObject(state)) return
    this.state.window = {
      width: clampNumber(state.width, { min: 900, max: 10000, fallback: 1280 }),
      height: clampNumber(state.height, { min: 600, max: 10000, fallback: 800 }),
      x: Number.isInteger(state.x) ? state.x : null,
      y: Number.isInteger(state.y) ? state.y : null,
      maximized: Boolean(state.maximized),
    }
    this.flush()
  }

  updateSettings(patch) {
    this.state.settings = applySettingsPatch(this.state.settings, patch)
    this.flush()
    return this.getSettings()
  }

  addRecent(kind, targetPath) {
    const normalized = normalizeOptionalPath(targetPath)
    if (!normalized) return
    if (kind === 'file') {
      this.state.recentFiles = pushRecent(this.state.recentFiles, normalized)
      this.state.settings.lastFile = normalized
    } else if (kind === 'folder') {
      this.state.recentFolders = pushRecent(this.state.recentFolders, normalized)
      this.state.settings.lastFolder = normalized
    }
    this.flush()
  }

  /** 最近列表 + lastFile/lastFolder 中把旧路径替换为新路径（重命名/移动后调用） */
  replaceRecentPath(fromPath, toPath) {
    const from = normalizeOptionalPath(fromPath)
    const to = normalizeOptionalPath(toPath)
    if (!from || !to) return
    const replace = (list) => normalizeRecentList(list.map((item) => remapPath(item, from, to) || item))
    this.state.recentFiles = replace(this.state.recentFiles)
    this.state.recentFolders = replace(this.state.recentFolders)
    if (this.state.settings.lastFile) {
      this.state.settings.lastFile = remapPath(this.state.settings.lastFile, from, to) || this.state.settings.lastFile
    }
    if (this.state.settings.lastFolder) {
      this.state.settings.lastFolder =
        remapPath(this.state.settings.lastFolder, from, to) || this.state.settings.lastFolder
    }
    this.flush()
  }

  removeRecentPath(targetPath) {
    const target = normalizeOptionalPath(targetPath)
    if (!target) return
    const matches = (item) => {
      const lower = item.toLowerCase()
      const base = target.toLowerCase().replace(/\\+$/, '')
      return lower === base || lower.startsWith(`${base}\\`)
    }
    this.state.recentFiles = this.state.recentFiles.filter((item) => !matches(item))
    this.state.recentFolders = this.state.recentFolders.filter((item) => !matches(item))
    if (this.state.settings.lastFile && matches(this.state.settings.lastFile)) this.state.settings.lastFile = null
    if (this.state.settings.lastFolder && matches(this.state.settings.lastFolder)) this.state.settings.lastFolder = null
    this.flush()
  }

  clearRecent(kind) {
    if (kind === 'file' || kind === 'all') this.state.recentFiles = []
    if (kind === 'folder' || kind === 'all') this.state.recentFolders = []
    this.flush()
  }

  /** 原子写盘：同目录临时文件 + 重命名 */
  flush() {
    const dir = path.dirname(this.filePath)
    const tmpPath = path.join(dir, `.state-${process.pid}-${Date.now().toString(36)}.tmp`)
    try {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), 'utf8')
      fs.renameSync(tmpPath, this.filePath)
    } catch (err) {
      try {
        fs.rmSync(tmpPath, { force: true })
      } catch {
        /* 忽略清理失败 */
      }
      console.warn('[state-store] 保存状态失败：', err.message)
    }
  }
}

module.exports = {
  StateStore,
  DEFAULT_SETTINGS,
  THEMES,
  VIEW_MODES,
  PREVIEW_STYLES,
  AI_MODELS,
  AI_PANEL_MODES,
  AI_CONTEXT_WINDOWS,
  AI_REASONING_EFFORTS,
  STARTUP_MODES,
  EDITOR_FONTS,
  TAB_SIZES,
  PREVIEW_WIDTHS,
  MAX_RECENT,
  MAX_OPEN_FOLDERS,
  MAX_CUSTOM_COMMANDS,
  NUMERIC_LIMITS,
  sanitizeSettings,
  sanitizeState,
  applySettingsPatch,
  normalizeRecentList,
  normalizeOpenFolders,
  pushRecent,
}
