/**
 * MoDex渲染层入口：启动流程、全局状态、动作单点分发、快捷键、
 * 文档生命周期（新建/打开/保存/另存/关闭/未保存确认）、设置持久化、
 * 欢迎页最近列表、可拖拽布局与 window.__qm 测试钩子。
 */

import {
  $,
  $$,
  el,
  debounce,
  clamp,
  countWords,
  createToastSystem,
  createContextMenu,
  makeDragResizer,
  copyText,
  normalizeFontSize,
  isSameOrInside,
  normalizeForCompare,
  rebasePath,
  collectImageFiles,
  hasImageItem,
  normalizeOpenFolders,
  resolveStartupRoots,
  isShortcutAllowedInSettings,
  resolveExternalChangeAction,
  keepFocusOnMousedown,
  MAX_ROOT_FOLDERS,
} from './util.js'
import { icons } from './icons.js'
import { initEditor } from './editor.js'
import { initPreview } from './preview.js'
import { initTree } from './tree.js'
import { initAiPanel } from './ai-panel.js'
import { initSettings } from './settings.js'
import { resolveShortcutAction, resolveShortcuts } from './shortcuts.js'
import { createLoadGuard } from './load-guard.js'
import { createEditorProxy } from './editor-proxy.js'
import { createFindBar } from './find-bar.js'
import { createLiveEditor } from '../vendor/live-editor.bundle.js'
import { parseMarkdown, renderMarkdownTokens } from './markdown.js'
import { processMarkdownImages } from './markdown-images.js'
import {
  CONTEXT_WINDOW_IDS,
  REASONING_EFFORTS,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_REASONING_EFFORT,
  MIN_OUTPUT_TOKENS,
  MAX_OUTPUT_TOKENS,
} from './ai-options.js'

const api = typeof window !== 'undefined' ? window.api : undefined

const DEFAULT_SETTINGS = {
  theme: 'system',
  viewMode: 'split',
  previewStyle: 'codex',
  sidebarVisible: true,
  sidebarWidth: 260,
  fontSize: 15,
  autoSave: false,
  lastFolder: null,
  lastFile: null,
  openFolders: [],
  activeFolder: null,
  aiPanelMode: 'closed',
  aiPanelWidth: 360,
  aiModel: 'deepseek-flash',
  aiIncludeContext: false,
  aiContextWindow: DEFAULT_CONTEXT_WINDOW,
  aiMaxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
  aiReasoningEffort: DEFAULT_REASONING_EFFORT,
  aiCustomCommands: [],
  restoreFoldersOnStartup: true,
  startupMode: 'welcome',
  editorFont: 'mono',
  tabSize: 2,
  wordWrap: true,
  previewSyncScroll: true,
  previewWidth: 'comfortable',
  shortcuts: {},
}
const VIEW_NAMES = { edit: '编辑', split: '分栏', preview: '预览', live: '实时' }
const SPLIT_STORAGE_KEY = 'qm:splitRatio'
const DOM_ACTIONS = {
  'toggle-sidebar': 'view:toggle-sidebar',
  'open-settings': 'app:settings',
  'new-doc': 'file:new',
  'open-file': 'file:open',
  'open-folder': 'file:open-folder',
  save: 'file:save',
  'save-as': 'file:save-as',
  'view-edit': 'view:edit',
  'view-split': 'view:split',
  'view-preview': 'view:preview',
  'theme-toggle': 'view:theme-toggle',
  'new-file': 'tree:new-file',
  'new-folder': 'tree:new-folder',
  'refresh-tree': 'tree:refresh',
}

/**
 * 预览样式（与 docs/PREVIEW-STYLE-SPEC.md 固定 id/名称一一对应）。
 * codex 为默认 base 样式，其余样式由 styles.css 中 data-preview-style 作用域覆盖。
 */
const PREVIEW_STYLE_OPTIONS = [
  { id: 'codex', label: '当前 · Codex 极简' },
  { id: 'github', label: 'GitHub 文档风' },
  { id: 'vue', label: 'Vue 文档风' },
  { id: 'notion', label: 'Notion 极简风' },
  { id: 'feishu', label: '飞书云文档风' },
  { id: 'tailwind', label: 'Tailwind Typography' },
  { id: 'serif', label: '报刊衬线风' },
]
const PREVIEW_STYLE_IDS = new Set(PREVIEW_STYLE_OPTIONS.map((option) => option.id))

/** AI 模型 id（与主进程 provider-registry 保持一致，仅用于渲染层清洗/兜底） */
const AI_MODEL_IDS = new Set(['deepseek-flash', 'deepseek-v4-pro'])
const AI_PANEL_MODES = new Set(['closed', 'open', 'rail'])
/** AI 生成参数枚举/范围：单一来源 ai-options.js，与主进程由契约测试对齐 */
const AI_CONTEXT_WINDOW_IDS = new Set(CONTEXT_WINDOW_IDS)
const AI_REASONING_EFFORT_IDS = new Set(REASONING_EFFORTS)
const AI_MAX_OUTPUT_TOKENS_MIN = MIN_OUTPUT_TOKENS
const AI_MAX_OUTPUT_TOKENS_MAX = MAX_OUTPUT_TOKENS
const AI_MAX_OUTPUT_TOKENS_DEFAULT = DEFAULT_MAX_OUTPUT_TOKENS
const STARTUP_MODES = new Set(['welcome', 'last-file'])
const EDITOR_FONTS = new Set(['mono', 'system'])
const TAB_SIZES = new Set([2, 4])
const PREVIEW_WIDTHS = new Set(['comfortable', 'wide', 'full'])
/** 预览正文最大宽度映射（CSS 变量 --preview-max-width） */
const PREVIEW_WIDTH_VALUES = { comfortable: '680px', wide: '820px', full: '100%' }
/** 输入框内仍放行的全局动作（与旧行为一致：保存 / 打开 / 新建 / AI / 设置） */
const ALLOWED_SHORTCUTS_IN_INPUT = new Set(['file:new', 'file:open', 'file:save', 'ai:toggle', 'app:settings'])

/**
 * 应用菜单定义（单条导航栏，内容与原生菜单一一对应，不新增功能）。
 * action：走既有 dispatch；command：走 api.runMenuCommand 原生能力。
 */
const APP_MENU_DEFS = [
  {
    id: 'file',
    label: '文件',
    items: [
      { label: '新建文档', hint: 'Ctrl+N', action: 'file:new' },
      { label: '打开文件…', hint: 'Ctrl+O', action: 'file:open' },
      { label: '添加文件夹…', action: 'file:open-folder' },
      { separator: true },
      { label: '保存', hint: 'Ctrl+S', action: 'file:save' },
      { label: '另存为…', hint: 'Ctrl+Shift+S', action: 'file:save-as' },
      { separator: true },
      { label: '关闭文档', hint: 'Ctrl+W', action: 'file:close' },
      { separator: true },
      { label: '退出', hint: 'Alt+F4', command: 'app:quit' },
    ],
  },
  {
    id: 'edit',
    label: '编辑',
    items: [
      { label: '撤销', hint: 'Ctrl+Z', command: 'undo' },
      { label: '重做', hint: 'Ctrl+Y', command: 'redo' },
      { separator: true },
      { label: '剪切', hint: 'Ctrl+X', command: 'cut' },
      { label: '复制', hint: 'Ctrl+C', command: 'copy' },
      { label: '粘贴', hint: 'Ctrl+V', command: 'paste' },
      { label: '全选', hint: 'Ctrl+A', command: 'selectAll' },
      { separator: true },
      { label: '查找…', hint: 'Ctrl+F', action: 'edit:find' },
    ],
  },
  {
    id: 'view',
    label: '视图',
    items: [
      { label: '编辑模式', hint: 'Ctrl+1', action: 'view:edit' },
      { label: '分栏模式', hint: 'Ctrl+2', action: 'view:split' },
      { label: '预览模式', hint: 'Ctrl+3', action: 'view:preview' },
      { label: '实时渲染', hint: 'Ctrl+4', action: 'view:live' },
      { separator: true },
      { label: '显示/隐藏侧栏', hint: 'Ctrl+Shift+E', action: 'view:toggle-sidebar' },
      { label: '切换浅色/深色主题', hint: 'Ctrl+Shift+T', action: 'view:theme-toggle' },
      { separator: true },
      { label: '放大字号', hint: 'Ctrl+=', action: 'view:zoom-in' },
      { label: '缩小字号', hint: 'Ctrl+-', action: 'view:zoom-out' },
      { label: '重置字号', hint: 'Ctrl+0', action: 'view:zoom-reset' },
      { separator: true },
      { label: '预览样式', hasSubmenu: true, menuKey: 'preview-style' },
      { label: 'AI 写作助手', hint: 'Ctrl+Shift+A', action: 'ai:toggle' },
      { label: '全屏', command: 'togglefullscreen' },
      { label: '开发者工具', hint: 'F12', command: 'toggleDevTools' },
    ],
  },
  {
    id: 'help',
    label: '帮助',
    items: [
      { label: '设置…', hint: 'Ctrl+,', action: 'app:settings' },
      { separator: true },
      { label: '键盘快捷键', action: 'app:settings-shortcuts' },
      { label: '关于 MoDex', action: 'app:settings-about' },
    ],
  },
]

const state = {
  settings: { ...DEFAULT_SETTINGS },
  paths: {},
  appVersion: '1.0.0',
  doc: null,
  rootFolders: [],
  activeFolder: null,
  viewMode: 'split',
  previewStyle: 'codex',
  theme: 'light',
  sidebarVisible: true,
  splitRatio: 0.5,
  wordCount: 0,
  recentFiles: [],
  recentFolders: [],
}
const ui = {}
let appEl = null
let editor = null
let textEditor = null
let liveEditor = null
let findBar = null
let preview = null
let tree = null
let toast = null
let menus = null
let appMenus = null
let aiPanel = null
let settingsPage = null
/** 打开文档的并发令牌：只允许最后一次打开请求落地 */
const documentLoads = createLoadGuard()
let appMenuOpenKind = null
let lastClosedAppMenu = { kind: '', at: 0 }
let appSubmenuOpen = false
let watchedRootsKey = ''
let pendingTreeRoots = new Set()
let lastReportedDirty = null
let autoSaveWarned = false
let lastAction = { name: '', at: 0 }
let settingsPatch = {}
let readyResolve = null
/** 保存状态：idle | saving | error（用于状态栏展示） */
let saveStatus = 'idle'
/** 保存单飞：同一文档同时只有一个保存在飞，期间的新编辑合并到下一轮 */
let saveChain = null
let saveAgain = false
/** 保存进行中收到的外部变更（只保留当前文档的最新事件）：saveChain 结束后统一重放 */
let pendingFileChange = null
/** pendingFileChange 的递增序号：冲突解决时区分「解决前已存在」与「解决期间新到」的事件 */
let pendingFileChangeSeq = 0
/** 最近自己保存写出的版本哈希：重放外部变更时用于过滤自身写入事件，避免误报 */
const selfWrittenHashes = new Set()
/** 外部变更提示条状态：{ kind: 'changed'|'deleted', version } */
let fileChange = null
const ready = new Promise((resolve) => {
  readyResolve = resolve
})

// ---------------------------------------------------------------------------
// 模块间上下文（editor / preview / tree 通过它回传事件）
// ---------------------------------------------------------------------------

const ctx = {
  toast: (message, type = 'info') => toast?.show(message, type),
  showContextMenu: (x, y, items) => {
    closeAppMenu()
    menus?.open(x, y, items)
  },
  copyText,
  onContentChange: handleContentChange,
  onImagesPasted: handleImagesPasted,
  onCursorChange: (line, column) => {
    if (ui.statusPos) ui.statusPos.textContent = `行 ${line}, 列 ${column}`
  },
  onEditorScroll: (ratio) => {
    if (!state.settings.previewSyncScroll) return
    if (state.viewMode === 'split') preview?.setScrollRatio(ratio)
  },
  onPreviewScroll: (ratio) => {
    if (!state.settings.previewSyncScroll) return
    if (state.viewMode === 'split') editor?.setScrollRatio(ratio)
  },
  /** Tab 缩进宽度（设置页可调，editor 在按键时读取） */
  getTabSize: () => (Number(state.settings.tabSize) === 4 ? 4 : 2),
  openTreeFile: (path) => loadFilePath(path),
  openLinkedFile: (path) => loadFilePath(path),
  openExternal: async (url) => {
    try {
      const result = await api.openExternal(url)
      if (result && result.ok === false) toast?.error(result.error || '无法打开外部链接')
    } catch (error) {
      toast?.error(`无法打开链接：${error?.message || error}`)
    }
  },
  reveal: async (targetPath) => {
    try {
      await api.revealInExplorer(targetPath)
    } catch (error) {
      toast?.error(`打开资源管理器失败：${error?.message || error}`)
    }
  },
  beforeDelete: handleBeforeDelete,
  onRenamed: handleRenamed,
  onDeleted: handleDeleted,
  onRootsChange: (payload) => handleRootsChange(payload),
}

// ---------------------------------------------------------------------------
// 外观：主题 / 视图 / 侧栏 / 字号 / 分栏比例
// ---------------------------------------------------------------------------

function resolveTheme(preference) {
  if (preference === 'dark' || preference === 'light') return preference
  try {
    return window.matchMedia?.('(prefers-color-scheme: dark)')?.matches ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

function applyTheme(theme) {
  const resolved = theme === 'dark' ? 'dark' : 'light'
  state.theme = resolved
  if (appEl) appEl.dataset.theme = resolved
  if (ui.themeIcon) ui.themeIcon.innerHTML = resolved === 'dark' ? icons.sun : icons.moon
  if (ui.themeButton) {
    const label = resolved === 'dark' ? '切换到浅色主题 (Ctrl+Shift+T)' : '切换到深色主题 (Ctrl+Shift+T)'
    ui.themeButton.title = label
    ui.themeButton.setAttribute('aria-label', label)
  }
}

/** 应用预览样式（仅影响预览区，见 styles.css 末尾 7 套作用域样式） */
function applyPreviewStyle(style) {
  const next = PREVIEW_STYLE_IDS.has(style) ? style : 'codex'
  state.previewStyle = next
  state.settings.previewStyle = next
  if (appEl) appEl.dataset.previewStyle = next
  // 同步二级菜单的 ✓ 与 data-checked（菜单隐藏时也保持 DOM 状态正确）
  buildAppPreviewSubmenu()
}

/**
 * 选择预览样式：应用 + 持久化（用户菜单选择与 __qm 钩子共用）。
 * @param {string} style
 * @param {{persist?: boolean, notify?: boolean}} options
 */
function selectPreviewStyle(style, { persist = true, notify = true } = {}) {
  if (!PREVIEW_STYLE_IDS.has(style)) return false
  applyPreviewStyle(style)
  if (persist) persistSettings({ previewStyle: style })
  if (notify) {
    const option = PREVIEW_STYLE_OPTIONS.find((item) => item.id === style)
    toast?.success(`已切换到「${option ? option.label : style}」`)
  }
  return true
}

function toggleTheme() {
  const next = state.theme === 'dark' ? 'light' : 'dark'
  applyTheme(next)
  persistSettings({ theme: next })
}

/** 设置页：主题三态（跟随系统 / 浅色 / 深色） */
function setThemePreference(preference) {
  const next = ['system', 'light', 'dark'].includes(preference) ? preference : 'system'
  state.settings.theme = next
  applyTheme(resolveTheme(next))
  persistSettings({ theme: next })
}

/** 设置页：侧栏宽度（拖拽与设置页共用同一持久化字段） */
function setSidebarWidth(width) {
  const next = Math.round(clamp(Number(width) || state.settings.sidebarWidth, 180, 520))
  state.settings.sidebarWidth = next
  applySidebarWidth()
  persistSettings({ sidebarWidth: next })
}

/** 设置页：正文字号（与 Ctrl+= / Ctrl+- 共用 normalizeFontSize） */
function setFontSize(size) {
  const next = normalizeFontSize(size)
  state.settings.fontSize = next
  applyFontSize()
  persistSettings({ fontSize: next })
}

function applyViewMode() {
  if (appEl) appEl.dataset.view = state.viewMode
  if (ui.statusMode) ui.statusMode.textContent = VIEW_NAMES[state.viewMode] || '分栏'
}

function setViewMode(mode, { persist = true } = {}) {
  if (!VIEW_NAMES[mode]) return
  if (mode === 'live' && !liveEditor) {
    toast?.error?.('实时渲染不可用')
    return
  }
  const previous = state.viewMode
  if (previous === mode) {
    applyViewMode()
    if (mode !== 'edit' && mode !== 'live') renderPreview(true)
    if (persist) persistSettings({ viewMode: mode })
    return
  }
  const active = document.activeElement
  const wasEditorFocused = Boolean(
    active && (active.id === 'editor' || (active instanceof Element && active.closest('#live-editor')))
  )
  // 跨编辑器切换时先保存当前选区偏移（两种编辑器的选区都是源码偏移，可直接换算）
  const selection =
    previous === 'live'
      ? liveEditor?.getSelection?.() || null
      : textEditor?.getSelection?.() || null

  state.viewMode = mode
  applyViewMode()

  if (previous === 'live' && mode !== 'live') {
    textEditor?.setContent?.(state.doc?.content ?? '')
    if (selection) textEditor?.selectRange?.(selection.start, selection.end, { scroll: false })
  } else if (mode === 'live') {
    // 第一次进入实时模式时把当前文档同步给实时编辑器；之后内容通过 onContentChange 保持同步
    const content = state.doc?.content ?? textEditor?.getContent?.() ?? ''
    liveEditor?.setContent?.(content)
    if (selection) liveEditor?.selectRange?.(selection.start, selection.end, { scroll: false })
  }

  // 从编辑 / 实时模式切回时补一次预览渲染（这两种模式下输入不解析预览）
  if (mode !== 'edit' && mode !== 'live') renderPreview(true)
  if (persist) persistSettings({ viewMode: mode })
  if (wasEditorFocused) (mode === 'live' ? liveEditor : textEditor)?.focus?.()
  if (mode === 'live') liveEditor?.requestMeasure?.()
}

function applySidebar() {
  if (appEl) appEl.dataset.sidebar = state.sidebarVisible ? 'visible' : 'hidden'
  const button = $('[data-action="toggle-sidebar"]')
  if (button) {
    button.setAttribute('aria-pressed', String(state.sidebarVisible))
    button.title = `${state.sidebarVisible ? '隐藏' : '显示'}侧栏 (Ctrl+Shift+E / Ctrl+B)`
  }
}

/** 侧栏显隐时短暂启用网格列过渡（不影响拖拽调宽） */
let layoutAnimTimer = null
function animateLayout() {
  if (!appEl) return
  appEl.classList.add('is-layout-anim')
  if (layoutAnimTimer) clearTimeout(layoutAnimTimer)
  layoutAnimTimer = setTimeout(() => {
    layoutAnimTimer = null
    appEl.classList.remove('is-layout-anim')
  }, 240)
}

function setSidebarVisible(visible, { persist = true } = {}) {
  state.sidebarVisible = Boolean(visible)
  animateLayout()
  applySidebar()
  if (persist) persistSettings({ sidebarVisible: state.sidebarVisible })
}

function toggleSidebar() {
  setSidebarVisible(!state.sidebarVisible)
}

function applySidebarWidth() {
  const width = Math.round(clamp(state.settings.sidebarWidth, 180, 520))
  if (appEl) appEl.style.setProperty('--sidebar-width', `${width}px`)
}

function applySplitRatio() {
  const ratio = clamp(state.splitRatio, 0.25, 0.75)
  state.splitRatio = ratio
  if (appEl) appEl.style.setProperty('--split-left', `${(ratio * 100).toFixed(2)}%`)
}

function applyFontSize() {
  const size = normalizeFontSize(state.settings.fontSize)
  state.settings.fontSize = size
  if (appEl) appEl.style.setProperty('--editor-font-size', `${size}px`)
}

function zoomFont(delta) {
  const current = normalizeFontSize(state.settings.fontSize)
  const next = delta === 0 ? 15 : normalizeFontSize(current + delta)
  if (next === current) return
  persistSettings({ fontSize: next })
  applyFontSize()
}

/** 编辑器字体：等宽 / 系统（通过 #app data 属性切换 CSS） */
function applyEditorFont() {
  if (!appEl) return
  appEl.dataset.editorFont = EDITOR_FONTS.has(state.settings.editorFont) ? state.settings.editorFont : 'mono'
}

/** Tab 宽度：Tab 插入空格数与 CSS tab-size 共用 --editor-tab-size */
function applyEditorTabSize() {
  if (!appEl) return
  const size = TAB_SIZES.has(Number(state.settings.tabSize)) ? Number(state.settings.tabSize) : 2
  appEl.style.setProperty('--editor-tab-size', String(size))
}

/** 自动换行：textarea wrap 属性 + CSS（关闭时横向滚动） */
function applyWordWrap() {
  const enabled = Boolean(state.settings.wordWrap)
  if (appEl) appEl.dataset.wordWrap = enabled ? 'on' : 'off'
  textEditor?.applyWordWrap?.(enabled)
  liveEditor?.applyWordWrap?.(enabled)
}

/** 预览正文宽度：舒适 680 / 宽松 820 / 全宽 100% */
function applyPreviewWidth() {
  if (!appEl) return
  const value = PREVIEW_WIDTH_VALUES[state.settings.previewWidth] || PREVIEW_WIDTH_VALUES.comfortable
  appEl.style.setProperty('--preview-max-width', value)
}

/** 设置页：编辑器字体 */
function setEditorFont(font) {
  state.settings.editorFont = EDITOR_FONTS.has(font) ? font : 'mono'
  applyEditorFont()
  persistSettings({ editorFont: state.settings.editorFont })
}

/** 设置页：Tab 宽度（2 / 4 空格） */
function setTabSize(size) {
  const next = TAB_SIZES.has(Number(size)) ? Number(size) : 2
  state.settings.tabSize = next
  applyEditorTabSize()
  persistSettings({ tabSize: next })
}

/** 设置页：自动换行 */
function setWordWrap(enabled) {
  state.settings.wordWrap = Boolean(enabled)
  applyWordWrap()
  persistSettings({ wordWrap: state.settings.wordWrap })
}

/** 设置页：预览同步滚动（只影响编辑/预览之间的联动，不影响各自滚动） */
function setPreviewSyncScroll(enabled) {
  state.settings.previewSyncScroll = Boolean(enabled)
  persistSettings({ previewSyncScroll: state.settings.previewSyncScroll })
}

/** 设置页：预览正文宽度 */
function setPreviewWidth(width) {
  state.settings.previewWidth = PREVIEW_WIDTHS.has(width) ? width : 'comfortable'
  applyPreviewWidth()
  persistSettings({ previewWidth: state.settings.previewWidth })
}

/** 设置页：启动时是否恢复上次打开的文件夹 */
function setRestoreFoldersOnStartup(enabled) {
  state.settings.restoreFoldersOnStartup = Boolean(enabled)
  persistSettings({ restoreFoldersOnStartup: state.settings.restoreFoldersOnStartup })
}

/** 设置页：启动时打开欢迎页 / 上次打开的文件 */
function setStartupMode(mode) {
  state.settings.startupMode = STARTUP_MODES.has(mode) ? mode : 'welcome'
  persistSettings({ startupMode: state.settings.startupMode })
}

function readSplitRatio() {
  try {
    const raw = localStorage.getItem(SPLIT_STORAGE_KEY)
    // 注意：Number(null) === 0，必须先判断原始值是否存在，否则首次启动会误判成 25/75
    if (raw === null || raw === '') return 0.5
    const value = Number(raw)
    if (!Number.isFinite(value) || value <= 0) return 0.5
    return clamp(value, 0.25, 0.75)
  } catch (error) {
    console.warn('[MoDex] 读取分栏比例失败', error)
  }
  return 0.5
}

function applySettings() {
  const settings = state.settings
  if (!['system', 'light', 'dark'].includes(settings.theme)) settings.theme = 'system'
  if (!VIEW_NAMES[settings.viewMode]) settings.viewMode = 'split'
  settings.sidebarVisible = Boolean(settings.sidebarVisible)
  settings.sidebarWidth = Math.round(clamp(settings.sidebarWidth, 180, 520))
  settings.fontSize = normalizeFontSize(settings.fontSize)
  if (!PREVIEW_STYLE_IDS.has(settings.previewStyle)) settings.previewStyle = 'codex'
  if (!AI_PANEL_MODES.has(settings.aiPanelMode)) settings.aiPanelMode = 'closed'
  settings.aiPanelWidth = Math.round(clamp(settings.aiPanelWidth, 320, 560))
  if (!AI_MODEL_IDS.has(settings.aiModel)) settings.aiModel = 'deepseek-flash'
  settings.aiIncludeContext = Boolean(settings.aiIncludeContext)
  if (!AI_CONTEXT_WINDOW_IDS.has(settings.aiContextWindow)) settings.aiContextWindow = '128k'
  const aiMaxOutputTokens = Math.round(Number(settings.aiMaxOutputTokens))
  settings.aiMaxOutputTokens = Number.isFinite(aiMaxOutputTokens)
    ? clamp(aiMaxOutputTokens, AI_MAX_OUTPUT_TOKENS_MIN, AI_MAX_OUTPUT_TOKENS_MAX)
    : AI_MAX_OUTPUT_TOKENS_DEFAULT
  if (!AI_REASONING_EFFORT_IDS.has(settings.aiReasoningEffort)) settings.aiReasoningEffort = 'high'
  if (typeof settings.restoreFoldersOnStartup !== 'boolean') settings.restoreFoldersOnStartup = true
  if (!STARTUP_MODES.has(settings.startupMode)) settings.startupMode = 'welcome'
  if (!EDITOR_FONTS.has(settings.editorFont)) settings.editorFont = 'mono'
  settings.tabSize = TAB_SIZES.has(Number(settings.tabSize)) ? Number(settings.tabSize) : 2
  if (typeof settings.wordWrap !== 'boolean') settings.wordWrap = true
  if (typeof settings.previewSyncScroll !== 'boolean') settings.previewSyncScroll = true
  if (!PREVIEW_WIDTHS.has(settings.previewWidth)) settings.previewWidth = 'comfortable'
  if (!settings.shortcuts || typeof settings.shortcuts !== 'object') settings.shortcuts = {}

  // 多根工作区：清洗已保存的文件夹列表与当前激活根
  settings.openFolders = normalizeOpenFolders(settings.openFolders)
  const active = typeof settings.activeFolder === 'string' ? settings.activeFolder : null
  settings.activeFolder =
    active && settings.openFolders.some((item) => normalizeForCompare(item) === normalizeForCompare(active))
      ? active
      : settings.openFolders[0] || null
  state.rootFolders = settings.openFolders.slice()
  state.activeFolder = settings.activeFolder

  state.viewMode = settings.viewMode
  state.sidebarVisible = settings.sidebarVisible
  state.splitRatio = readSplitRatio()
  applyTheme(resolveTheme(settings.theme))
  applyPreviewStyle(settings.previewStyle)
  applyViewMode()
  applySidebar()
  applySidebarWidth()
  applySplitRatio()
  applyFontSize()
  applyEditorFont()
  applyEditorTabSize()
  applyWordWrap()
  applyPreviewWidth()
}

// normalizeOpenFolders 已抽到 util.js（与启动恢复计划共用，便于单测）

// ---------------------------------------------------------------------------
// 设置持久化（合并 300ms 内的修改）
// ---------------------------------------------------------------------------

const flushSettings = debounce(async () => {
  const patch = settingsPatch
  settingsPatch = {}
  if (!Object.keys(patch).length) return
  try {
    await api.saveSettings(patch)
  } catch (error) {
    toast?.error(`保存设置失败：${error?.message || error}`)
  }
}, 300)

function persistSettings(patch) {
  Object.assign(state.settings, patch)
  Object.assign(settingsPatch, patch)
  flushSettings()
  // 设置页若打开，同步控件显示（快捷键 / 菜单等外部入口改动设置时）
  settingsPage?.refresh?.()
}

/**
 * 设置备份导入：主进程按 Settings 契约清洗后应用，再同步外观 / 面板 / 设置页。
 * commands 为 null 表示备份未包含自定义 AI 指令（例如裸 settings 对象），保留现有指令；
 * 显式数组（含空数组）才覆盖保存（空数组 = 清空）。
 */
async function applyImportedSettings(patch, commands = null) {
  const saved = await api.saveSettings(patch && typeof patch === 'object' ? patch : {})
  if (saved && typeof saved === 'object') Object.assign(state.settings, saved)
  applySettings()
  applyWordWrap()
  aiPanel?.syncSettings?.()
  // 仅当备份显式提供指令数组时覆盖；未提供（null）时保持现有自定义指令不变
  if (Array.isArray(commands)) await saveAiCommands(commands)
  settingsPage?.refresh?.()
  return state.settings
}

/** 清空最近打开记录（设置页「关于与数据」） */
async function clearAllRecent() {
  await api.clearRecent('all')
  state.recentFiles = []
  state.recentFolders = []
  renderRecent()
}

/** 自定义 AI 指令：以主进程清洗后的结果为准，同步 settings、面板指令与设置页计数 */
async function saveAiCommands(list) {
  const settings = await api.saveSettings({ aiCustomCommands: Array.isArray(list) ? list : [] })
  const cleaned = settings?.aiCustomCommands || []
  state.settings.aiCustomCommands = cleaned
  aiPanel?.reloadCommands?.()
  settingsPage?.refresh?.()
  return cleaned
}

// ---------------------------------------------------------------------------
// 文档状态
// ---------------------------------------------------------------------------

function reportDirty(dirty) {
  const value = Boolean(dirty)
  if (lastReportedDirty === value) return
  lastReportedDirty = value
  try {
    api?.setDirty?.(value)
  } catch (error) {
    console.warn('[MoDex] 同步未保存状态失败', error)
  }
}

function updateDocUi() {
  if (!appEl) return
  scheduleAiContextRefresh()
  const doc = state.doc
  appEl.dataset.hasDoc = doc ? 'true' : 'false'
  appEl.dataset.dirty = doc && doc.dirty ? 'true' : 'false'
  syncDisabledStates()
  if (!doc) {
    if (ui.docTitle) ui.docTitle.textContent = '未命名.md'
    if (ui.docDir) {
      ui.docDir.textContent = ''
      ui.docDir.title = ''
    }
    if (ui.docDirty) ui.docDirty.hidden = true
    if (ui.statusPath) {
      ui.statusPath.textContent = '就绪'
      ui.statusPath.title = ''
    }
    if (ui.statusWords) ui.statusWords.textContent = '0 字'
    if (ui.statusSave) ui.statusSave.textContent = '已保存'
    if (ui.statusPos) ui.statusPos.textContent = '行 1, 列 1'
    document.title = 'MoDex'
    return
  }
  if (ui.docTitle) ui.docTitle.textContent = doc.fileName
  if (ui.docDir) {
    ui.docDir.textContent = doc.path ? api.dirname(doc.path) : '未保存的文档'
    ui.docDir.title = doc.path || ''
  }
  if (ui.docDirty) ui.docDirty.hidden = !doc.dirty
  document.title = `${doc.dirty ? '● ' : ''}${doc.fileName} — MoDex`
  if (ui.statusPath) {
    ui.statusPath.textContent = doc.path || doc.fileName
    ui.statusPath.title = doc.path || ''
  }
  if (ui.statusWords) ui.statusWords.textContent = `${state.wordCount} 字`
  if (ui.statusSave) {
    ui.statusSave.textContent =
      saveStatus === 'saving'
        ? '保存中…'
        : saveStatus === 'error'
          ? '保存失败'
          : doc.dirty
            ? '未保存'
            : '已保存'
  }
}

/** 刷新按钮在无根文件夹时禁用（工具栏已精简，仅保留侧栏刷新入口） */
function syncDisabledStates() {
  const hasRoots = state.rootFolders.length > 0
  for (const button of $$('[data-action="refresh-tree"]')) {
    button.disabled = !hasRoots
  }
}

function syncDirty() {
  if (!state.doc) {
    reportDirty(false)
    updateDocUi()
    return
  }
  const dirty =
    state.doc.savedContent === null ? true : state.doc.content !== state.doc.savedContent
  state.doc.dirty = dirty
  reportDirty(dirty)
  updateDocUi()
}

const scheduleAnalysis = debounce(() => {
  if (!state.doc) return
  state.wordCount = countWords(state.doc.content)
  if (ui.statusWords) ui.statusWords.textContent = `${state.wordCount} 字`
  renderPreview()
}, 120)

/** 文档 / 选区变化时，节流刷新 AI 面板的上下文 chip 与快捷提问可用性 */
const scheduleAiContextRefresh = debounce(() => {
  aiPanel?.refreshContext?.()
}, 120)

/**
 * 空闲自动保存：最后一次修改后 10 秒内没有新修改，且有未保存改动，就静默写盘一次。
 * - 任何输入（打字 / 粘贴 / AI 写回）都会重新计时；保存进行中再次输入由 saveDocument 的串行链处理
 * - 有路径的文档静默保存；未命名文档不打断用户（不弹另存为），只在状态栏提示一次
 * - 保存冲突（外部修改 / 删除）仍走确认对话框，不会静默覆盖
 * 不受 settings.autoSave 控制：该字段仅保留给旧配置，切换 / 关闭时的自动保存一直是开启的
 */
const IDLE_AUTOSAVE_DELAY = 10000
const scheduleAutoSave = debounce(async () => {
  if (!state.doc || !state.doc.dirty) return
  if (!state.doc.path) {
    if (!autoSaveWarned) {
      autoSaveWarned = true
      toast?.info('未命名文档需要先保存（Ctrl+S）后才能自动保存')
    }
    return
  }
  if (saveStatus === 'saving') {
    // 正在保存（手动或上一轮空闲触发）：等它结束后按当前内容再保存一次
    saveAgain = true
    return
  }
  await saveDocument({ silent: true })
}, IDLE_AUTOSAVE_DELAY)

function renderPreview(force = false) {
  if (!preview) return
  // 编辑 / 实时渲染模式看不到预览：先把解析推迟到切回分栏/预览时（force=true），长文档输入更流畅
  if (!force && (state.viewMode === 'edit' || state.viewMode === 'live')) return
  preview.render(state.doc ? state.doc.content : '')
}

function handleContentChange(text) {
  if (!state.doc) return
  state.doc.content = text
  if (saveStatus === 'error') saveStatus = 'idle'
  syncDirty()
  scheduleAnalysis()
  scheduleAutoSave()
  if (findBar?.isOpen?.()) findBar.refresh?.()
}

function applyDocument({
  path = null,
  content = '',
  version = null,
  hasBom = false,
  markDirty = false,
} = {}) {
  const text = String(content ?? '')
  // 切换 / 强制重载文档：上一份文档保存期间暂存的外部变更作废
  pendingFileChange = null
  state.doc = {
    path: path || null,
    fileName: path ? api.basename(path) : '未命名.md',
    content: text,
    savedContent: markDirty ? null : text,
    baseVersion: version || null,
    encoding: hasBom ? 'utf8-bom' : 'utf8',
    dirty: false,
  }
  state.wordCount = countWords(text)
  saveStatus = 'idle'
  autoSaveWarned = false
  // 切换文档时取消上一份文档挂起的空闲保存计时，避免对错文档触发
  scheduleAutoSave.cancel()
  // 审阅态是针对「发送时那篇文档」的，切换文档即失效
  aiPanel?.discardReview?.()
  editor?.setContent(text)
  if (editor?.isFindOpen?.()) editor.closeFind()
  preview?.setBaseDir(path ? api.dirname(path) : null)
  renderPreview()
  tree?.setCurrentFile(path || null)
  hideFileChangeBar()
  syncActiveFileWatch(path || null)
  syncDirty()
  if (ui.statusPos) ui.statusPos.textContent = '行 1, 列 1'
  editor?.focus()
  return true
}

function resetToWelcome() {
  // 关闭文档：当前文档保存期间暂存的外部变更作废
  pendingFileChange = null
  state.doc = null
  state.wordCount = 0
  saveStatus = 'idle'
  lastReportedDirty = null
  autoSaveWarned = false
  scheduleAutoSave.cancel()
  aiPanel?.discardReview?.()
  reportDirty(false)
  editor?.setContent('')
  if (editor?.isFindOpen?.()) editor.closeFind()
  preview?.setBaseDir(null)
  renderPreview()
  tree?.setCurrentFile(null)
  hideFileChangeBar()
  syncActiveFileWatch(null)
  updateDocUi()
}

/**
 * 提供给 AI 面板的当前文档上下文（文件名 / 全文 / 选区 / 字数 / 选区位置）。
 * 选区来源有两种：
 * - 当前编辑器（textarea 或实时渲染 CM6）的选区（编辑 / 分栏 / 实时模式）：
 *   带源码 start/end，可供「替换选区」定位
 * - 预览区的鼠标选区（预览模式，textarea 隐藏时）：优先通过预览 DOM→源码映射换算为
 *   源码 start/end 与源码文本（selectionFrom='preview'，可替换）；无法映射时退化为纯文本，
 *   start/end 为 null，只用于普通提问 / 引用 chip
 */
function getAiDocumentContext() {
  const selection = state.doc && editor ? editor.getSelection?.() : null
  let selectionStart = Number.isInteger(selection?.start) ? selection.start : null
  let selectionEnd = Number.isInteger(selection?.end) ? selection.end : null
  let selectionText = String(selection?.text || '')
  let selectionFrom = selectionText ? 'editor' : 'none'
  if (state.doc && state.viewMode === 'preview') {
    // 预览模式：编辑器选区是历史值，以预览区实际选中内容及其源码映射为准
    const mapped = preview?.getSelectionSource?.()
    if (mapped && Number.isInteger(mapped.start) && Number.isInteger(mapped.end)) {
      selectionText = String(mapped.text ?? '')
      selectionStart = mapped.start
      selectionEnd = mapped.end
      selectionFrom = 'preview'
    } else {
      const live = readPreviewSelection()
      selectionText = live
      selectionStart = null
      selectionEnd = null
      selectionFrom = live ? 'preview' : 'none'
    }
  }
  return {
    fileName: state.doc?.fileName || '',
    path: state.doc?.path || null,
    content: state.doc?.content || '',
    selectionText,
    selectionFrom,
    selectionStart: selectionFrom === 'none' ? null : Number.isInteger(selectionStart) ? selectionStart : null,
    selectionEnd: selectionFrom === 'none' ? null : Number.isInteger(selectionEnd) ? selectionEnd : null,
    wordCount: state.doc ? state.wordCount : 0,
  }
}

/** 预览区（#preview-pane）内当前被鼠标选中的纯文本；选区不在预览区内返回空串 */
function readPreviewSelection() {
  const pane = $('#preview-pane')
  if (!pane || typeof window.getSelection !== 'function') return ''
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return ''
  const range = selection.getRangeAt(0)
  const container = range.commonAncestorContainer
  const node = container.nodeType === Node.TEXT_NODE ? container.parentElement : container
  if (!node || !pane.contains(node)) return ''
  return String(selection.toString() || '').trim()
}

/**
 * 把 AI 回答写回文档（插入到光标 / 追加到文末 / 替换选区 / 整篇替换）。
 * - 走 editor.replaceRange（execCommand insertText），保留原生撤销栈， Ctrl+Z 可回退
 * - 预览模式下编辑器不可见：先切回分栏，让用户看到写入位置
 * - replace 选区时若文档已被用户改动（start/end 之外的内容变化不影响，只校验选中文本仍一致），则拒绝并提示
 * - document：用整篇新文替换全文（diff 预览应用后的结果）；target.path 与当前文档不同则拒绝
 * @param {'insert'|'append'|'replace'|'document'} mode
 * @param {string} text 已剥离围栏/客套的正文
 * @param {{ start?: number, end?: number, text?: string, path?: string }} [target] replace / document 时用于校验
 * @returns {{ ok: boolean, reason?: string }}
 */
function applyAiResult(mode, text, target = null) {
  if (!state.doc) return { ok: false, reason: '请先打开或新建一个文档' }
  const content = String(text ?? '')
  if (mode === 'document') {
    // diff 预览时的文档与当前不同：拒绝把一篇文档的修改写进另一篇
    if (target?.path && state.doc?.path && target.path !== state.doc.path) {
      return { ok: false, reason: '已切换到其它文档，请回到原文档后再应用' }
    }
    if (state.viewMode === 'preview') setViewMode('split')
    editor.replaceRange(0, editor.getContent().length, content)
    return { ok: true }
  }
  if (!content) return { ok: false, reason: '没有可写入的内容' }
  if (mode === 'replace') {
    const start = Number(target?.start)
    const end = Number(target?.end)
    const current = editor.getContent()
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > current.length || start > end) {
      return { ok: false, reason: '原文选区已失效，请重新选择后再试' }
    }
    // 发送时记录了文档路径：期间切换到其它文档就不把回答写进去（未命名 → 保存后路径变化不影响）
    if (target?.path && state.doc?.path && target.path !== state.doc.path) {
      return { ok: false, reason: '已切换到其它文档，请回到原文档后再替换' }
    }
    // 选区文本与发送时不一致：用户期间改动了这段文字，拒绝静默覆盖
    if (typeof target?.text === 'string' && current.slice(start, end) !== target.text) {
      return { ok: false, reason: '选中的原文已被修改，请重新选择后再替换' }
    }
    if (state.viewMode === 'preview') setViewMode('split')
    editor.replaceRange(start, end, content)
    return { ok: true }
  }
  if (state.viewMode === 'preview') setViewMode('split')
  if (mode === 'append') {
    editor.appendToEnd(content)
    return { ok: true }
  }
  const selection = editor.getSelection()
  editor.replaceRange(selection.start, selection.end, content)
  return { ok: true }
}

/** 当前可用的 AI 指令（自定义 + 内置），供右键菜单渲染 */
function aiCommandsForMenu() {
  return aiPanel?.getCommands?.() || []
}

/** 把 File 读成 base64（不走 FileReader 的 data: 前缀） */
function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || '').replace(/^data:[^;]*;base64,/, ''))
    reader.onerror = () => reject(reader.error || new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
}

/**
 * 粘贴 / 拖入图片：保存到文档目录下的 assets/，并在发送时的光标 / 选区处插入 Markdown 引用。
 * - 未命名文档：先走另存为（复用 saveDocument），用户取消则中止、不写图
 * - 多张按顺序插入，每张独占一行；单张且当前行有内容时前后补换行
 * - 任一张失败只提示该张，不影响其它
 * @param {File[]} images
 * @param {{ start: number, end: number }} target 发送时的选区（粘贴后光标可能已变）
 */
async function handleImagesPasted(images, target) {
  if (!state.doc || !Array.isArray(images) || images.length === 0) return
  if (typeof api?.saveImage !== 'function') {
    toast?.error('当前版本不支持粘贴图片')
    return
  }
  if (!state.doc.path) {
    toast?.info('请先保存文档，再粘贴图片')
    const saved = await saveDocument()
    if (!saved || !state.doc?.path) return
  }
  const dirPath = api.dirname(state.doc.path)
  const docPathAtSend = state.doc.path
  const refs = []
  for (const image of images.slice(0, 20)) {
    const mime = String(image.type || '').toLowerCase()
    if (!mime.startsWith('image/')) continue
    let base64
    try {
      base64 = await readFileAsBase64(image)
    } catch (error) {
      toast?.error(`读取图片失败：${error?.message || error}`)
      continue
    }
    const result = await api.saveImage(dirPath, mime, base64)
    if (!result || result.ok === false) {
      toast?.error(result?.error || `保存图片失败：${image.name || mime}`)
      continue
    }
    const alt = (image.name || 'image').replace(/\.[^.]+$/, '').replace(/[[\]\n]/g, ' ').trim().slice(0, 60) || 'image'
    refs.push(`![${alt}](${result.relative})`)
  }
  if (!refs.length) return
  if (state.viewMode === 'preview') setViewMode('split')
  // 在发送时的选区处插入；期间切换了文档则放弃旧位置，改用当前光标
  const selection = editor.getSelection()
  const sameDoc = state.doc && state.doc.path === docPathAtSend
  const start = sameDoc && target && Number.isInteger(target.start) ? target.start : selection.start
  const end = sameDoc && target && Number.isInteger(target.end) ? target.end : selection.end
  const value = editor.getContent()
  const before = value.slice(0, start)
  const after = value.slice(end)
  const needsLeadingBreak = before.length > 0 && !before.endsWith('\n')
  const needsTrailingBreak = after.length > 0 && !after.startsWith('\n')
  const text = `${needsLeadingBreak ? '\n' : ''}${refs.join('\n')}${needsTrailingBreak ? '\n' : ''}`
  editor.replaceRange(start, end, text)
  if (refs.length === 1) toast?.success('已插入图片')
  else toast?.success(`已插入 ${refs.length} 张图片`)
  scheduleAnalysis()
}

/** 编辑器右键菜单：原生编辑命令 + AI 指令（带 AI · 前缀，禁用态显示原因） */
function openEditorContextMenu(event) {
  event.preventDefault()
  const hasDoc = Boolean(state.doc)
  const hasSelection = Boolean(state.doc) && editor.getSelection().text.length > 0
  const items = [
    { label: '剪切', disabled: !hasSelection, hint: 'Ctrl+X', onSelect: () => runMenuCommand('cut') },
    { label: '复制', disabled: !hasSelection, hint: 'Ctrl+C', onSelect: () => runMenuCommand('copy') },
    { label: '粘贴', hint: 'Ctrl+V', onSelect: () => runMenuCommand('paste') },
    { label: '全选', hint: 'Ctrl+A', onSelect: () => runMenuCommand('selectAll') },
    { separator: true },
    { label: '查找…', hint: 'Ctrl+F', onSelect: () => editor.openFind() },
  ]
  const commands = aiCommandsForMenu()
  if (commands.length) {
    items.push({ separator: true })
    // 有选中文字（编辑器或预览区）时优先提供「添加到对话」：把选区作为引用放进 AI 输入框（Codex 式）
    const aiHasSelection = String(getAiDocumentContext().selectionText || '').trim().length > 0
    if (aiHasSelection && aiPanel?.getMode?.() !== 'closed') {
      items.push({
        label: '添加到 AI 对话',
        icon: 'ai',
        hint: '引用选中内容',
        onSelect: () => aiPanel?.addSelectionToComposer?.(),
      })
    }
    for (const command of commands) {
      const availability = aiPanel?.commandAvailability?.(command) || { ok: true }
      items.push({
        label: `AI · ${command.label}`,
        icon: 'ai',
        disabled: !availability.ok,
        hint: availability.ok ? '' : availability.reason,
        onSelect: () => aiPanel?.runCommand?.(command.id),
      })
    }
    items.push({ separator: true })
    items.push({
      label: 'AI · 打开面板',
      icon: 'ai',
      onSelect: () => aiPanel?.open(),
    })
  }
  ctx.showContextMenu(event.clientX, event.clientY, items)
}

async function newDocument() {
  if (!(await autoSaveBeforeLeave())) return
  documentLoads.invalidate()
  applyDocument({ path: null, content: '', markDirty: true })
}

/**
 * 离开当前文档前的自动保存（切换文件 / 新建 / 关闭文档 / 关闭窗口共用）。
 * 有 path 静默写盘（走版本校验与冲突处理），未命名文档走另存为。
 * @returns {Promise<boolean>} true 表示可以继续离开；false 表示取消或失败，应中止操作。
 */
async function autoSaveBeforeLeave() {
  if (!state.doc || !state.doc.dirty) return true
  const doc = state.doc
  const saved = doc.path
    ? await saveDocument({ silent: true })
    : await saveDocumentAs({ silent: true })
  if (saved) {
    if (state.doc === doc) toast?.success('已自动保存')
    return true
  }
  // 冲突处理中选择「重新加载」会把文档替换为磁盘内容并清除 dirty，此时允许继续离开
  if (state.doc !== doc || !state.doc || !state.doc.dirty) return true
  return false
}

/** 删除当前文件等破坏性操作沿用原有的保存/不保存/取消确认 */
async function confirmUnsavedIfNeeded() {
  if (!state.doc || !state.doc.dirty) return true
  let choice
  try {
    choice = await api.confirmUnsaved(state.doc.fileName)
  } catch (error) {
    toast?.error(`无法确认保存状态：${error?.message || error}`)
    return false
  }
  if (choice === 'save') return saveDocument()
  return choice === 'discard'
}

// ---------------------------------------------------------------------------
// 打开文件 / 文件夹
// ---------------------------------------------------------------------------

async function loadFilePath(path, { force = false } = {}) {
  if (!path) return false
  if (!force && !(await autoSaveBeforeLeave())) return false
  // 并发打开：只让最后一次请求落地，避免先发起的旧请求晚返回后覆盖新文档
  const token = documentLoads.begin()
  let result
  try {
    result = await api.readFile(path)
  } catch (error) {
    if (documentLoads.isCurrent(token)) toast?.error(`打开文件失败：${error?.message || error}`)
    return false
  }
  if (!documentLoads.isCurrent(token)) return false
  if (!result || !result.ok) {
    toast?.error(result?.error || `无法打开文件：${path}`)
    return false
  }
  applyDocument({
    path: result.path || path,
    content: result.content,
    version: result.version,
    hasBom: result.hasBom,
  })
  await rememberRecent('file', result.path || path)
  return true
}

async function openFileDialog() {
  if (!(await autoSaveBeforeLeave())) return
  const token = documentLoads.begin()
  let result
  try {
    result = await api.openFile()
  } catch (error) {
    if (documentLoads.isCurrent(token)) toast?.error(`打开文件失败：${error?.message || error}`)
    return
  }
  if (!documentLoads.isCurrent(token)) return
  if (!result || result.canceled) {
    editor?.focus()
    return
  }
  if (result.error) {
    toast?.error(result.error)
    return
  }
  if (!result.path) return
  if (typeof result.content === 'string') {
    applyDocument({
      path: result.path,
      content: result.content,
      version: result.version,
      hasBom: result.hasBom,
    })
    await rememberRecent('file', result.path)
  } else {
    await loadFilePath(result.path, { force: true })
  }
  editor?.focus()
}

async function openRecentFile(path) {
  if (path) await loadFilePath(path)
}

/** 处理来自外部的打开请求（应用已运行时再次双击文件/文件夹 / second-instance 转发） */
async function handleExternalOpen(targetPath) {
  if (!targetPath) return
  let info = null
  try {
    info = await api.pathInfo(targetPath)
  } catch (error) {
    console.warn('[MoDex] 读取外部打开目标失败', error)
  }
  if (info && info.ok && info.exists && info.isDirectory) {
    await openRecentFolder(targetPath)
    return
  }
  if (info && info.ok && info.exists) {
    await openRecentFile(targetPath)
    return
  }
  toast?.error(`无法打开：${targetPath}`)
}

async function openFolderDialog() {
  let result
  try {
    result = await api.openFolder()
  } catch (error) {
    toast?.error(`打开文件夹失败：${error?.message || error}`)
    return
  }
  if (!result || result.canceled || !result.path) return
  // 多根语义：打开文件夹 = 添加一个根（已存在则展开并激活）
  await openRoot(result.path)
}

async function openRecentFolder(path) {
  if (path) await openRoot(path)
}

/** 添加一个根文件夹（对话框 / 欢迎页 / 最近列表 / 外部打开） */
async function openRoot(path) {
  if (!path || !tree) return false
  let ok = false
  try {
    ok = await tree.addRoot(path)
  } catch (error) {
    toast?.error(`打开文件夹失败：${error?.message || error}`)
    return false
  }
  if (!ok) return false
  await rememberRecent('folder', path)
  if (state.doc?.path) tree.setCurrentFile(state.doc.path)
  return true
}

/** 用给定列表替换全部根（启动恢复 / __qm.openRoots） */
async function replaceRoots(paths, preferredActive = null) {
  if (!tree) return false
  let result = []
  try {
    result = await tree.setRoots(paths, preferredActive)
  } catch (error) {
    toast?.error(`打开文件夹失败：${error?.message || error}`)
    return false
  }
  if (state.doc?.path) tree.setCurrentFile(state.doc.path)
  return result
}

/** 从侧栏列表移除一个根（不删除磁盘内容；当前文档保持打开） */
function removeRoot(path) {
  return tree ? tree.removeRoot(path) : false
}

/** 文件树根变化回调：同步 app 状态、监听与持久化 */
function handleRootsChange(payload = {}) {
  const rootFolders = Array.isArray(payload.rootFolders)
    ? payload.rootFolders.slice(0, MAX_ROOT_FOLDERS)
    : []
  const activeFolder = payload.activeFolder || null
  state.rootFolders = rootFolders
  state.activeFolder = activeFolder
  state.settings.openFolders = rootFolders
  state.settings.activeFolder = activeFolder
  if (appEl) appEl.dataset.hasRoot = rootFolders.length > 0 ? 'true' : 'false'
  syncRootsWatcher(rootFolders)
  syncDisabledStates()
  persistSettings({
    openFolders: rootFolders,
    activeFolder,
    // 兼容既有 lastFolder（用于未命名文档的默认保存目录）
    lastFolder: activeFolder || rootFolders[0] || null,
  })
}

/**
 * 清空运行时的根文件夹状态（不修改 settings.openFolders / activeFolder 持久值）。
 * 启动时没有可恢复的根：applySettings 已把持久化列表写进 state，但侧栏树实际为空；
 * 这里让 state、data-has-root、刷新按钮禁用态与主进程监听都回到「无根」状态，
 * 保证 __qm.getState 与侧栏一致，同时保留持久值以便用户以后重新开启「启动时恢复上次文件夹」。
 */
function clearRuntimeRootFolders() {
  state.rootFolders = []
  state.activeFolder = null
  if (appEl) appEl.dataset.hasRoot = 'false'
  syncRootsWatcher([])
  syncDisabledStates()
}

/** 通知主进程为全部根建立监听（兼容尚未更新的旧 preload） */
function syncRootsWatcher(rootFolders) {
  const list = Array.isArray(rootFolders) ? rootFolders.slice() : []
  const key = JSON.stringify(list)
  if (watchedRootsKey === key) return
  watchedRootsKey = key
  try {
    if (typeof api?.setRoots === 'function') {
      const promise = api.setRoots(list)
      if (promise && typeof promise.catch === 'function') {
        promise.catch((error) => console.warn('[MoDex] 设置目录监听失败', error))
      }
      return
    }
    // 过渡兼容：旧 preload 只有 setRoot（主进程更新后走 setRoots）
    if (typeof api?.setRoot === 'function') {
      const fallback = list.length === 1 ? list[0] : null
      const promise = api.setRoot(fallback)
      if (promise && typeof promise.catch === 'function') {
        promise.catch((error) => console.warn('[MoDex] 设置目录监听失败', error))
      }
    }
  } catch (error) {
    console.warn('[MoDex] 设置目录监听失败', error)
  }
}

// ---------------------------------------------------------------------------
// 保存 / 关闭
// ---------------------------------------------------------------------------

function suggestedSavePath() {
  if (!state.doc) return null
  if (state.doc.path) return state.doc.path
  const folder =
    state.settings.lastFolder || state.activeFolder || state.rootFolders[0] || null
  if (!folder) return null
  try {
    return api.joinPath(folder, state.doc.fileName || '未命名.md')
  } catch {
    return null
  }
}

/**
 * 保存当前文档。同一时刻只允许一个保存循环在飞；保存期间的新编辑合并到下一轮，
 * 避免「旧请求晚完成 → 覆盖新内容/假已保存」。
 * 保存链结束后统一重放保存期间暂存的外部变更（见 handleExternalFileChange）。
 */
async function saveDocument({ silent = false } = {}) {
  if (!state.doc) return false
  if (!state.doc.path) return saveDocumentAs({ silent })
  if (saveChain) {
    saveAgain = true
    return saveChain
  }
  saveChain = (async () => {
    let ok = false
    do {
      saveAgain = false
      ok = await runSaveLoop({ silent })
    } while (ok && saveAgain)
    saveAgain = false
    return ok
  })().finally(async () => {
    saveChain = null
    // 保存链彻底结束后再重放暂存的外部变更（冲突处理 / 自身写入都已有结论）
    await replayPendingFileChange()
  })
  return saveChain
}

/** 记录自己保存写出的版本哈希（保留最近 20 个）：重放外部变更时过滤自身写入事件 */
function rememberSelfWrite(version) {
  const hash = version && typeof version.hash === 'string' ? version.hash : ''
  if (!hash) return
  selfWrittenHashes.add(hash)
  while (selfWrittenHashes.size > 20) {
    selfWrittenHashes.delete(selfWrittenHashes.values().next().value)
  }
}

async function runSaveLoop({ silent = false } = {}) {
  const doc = state.doc
  if (!doc) return false

  setSaveStatus('saving')
  for (;;) {
    const content = doc.content
    let result
    try {
      result = await api.saveFile({
        filePath: doc.path,
        content,
        baseVersion: doc.baseVersion,
        mode: 'update',
        encoding: doc.encoding || 'utf8',
      })
    } catch (error) {
      setSaveStatus('error')
      toast?.error(`保存失败：${error?.message || error}`)
      return false
    }

    if (!result || !result.ok) {
      if (result?.code === 'CONFLICT') {
        return handleSaveConflict(result, doc, { silent })
      }
      setSaveStatus('error')
      toast?.error(result?.error || '保存失败')
      return false
    }

    if (state.doc !== doc) return true
    doc.baseVersion = result.version
    rememberSelfWrite(result.version)
    if (doc.content === content) {
      doc.savedContent = content
      saveStatus = 'idle'
      syncDirty()
      tree?.setCurrentFile(doc.path)
      syncActiveFileWatch(doc.path)
      if (!silent) toast?.success('已保存')
      await rememberRecent('file', doc.path)
      return true
    }
    // 保存期间又编辑了：继续保存最新内容，不能把旧内容标记为已保存
  }
}

function setSaveStatus(status) {
  saveStatus = status
  updateDocUi()
}

async function handleSaveConflict(result, doc, { silent = false } = {}) {
  // 冲突处理期间暂存的外部事件：只在用户明确解决（覆盖 / 重建 / 另存 / 重载）后清除，
  // 取消或失败时保留给保存链结束后重放（展示提示条）；处理期间新到的事件（序号已变）也会保留。
  const capturePending = () => ({ pending: pendingFileChange, seq: pendingFileChangeSeq })
  const settleConflictPending = (mark) => {
    if (state.doc !== doc) return
    // 解决前已存在的 pending 被本次写入 / 另存覆盖，清掉；若期间又收到新事件则保留给重放
    if (pendingFileChange === mark.pending && pendingFileChangeSeq === mark.seq) {
      pendingFileChange = null
    }
    // 已由用户确认覆盖 / 重建 / 另存：旧的「磁盘已修改 / 已删除」提示条不再成立
    hideFileChangeBar()
  }
  try {
    if (result.reason === 'deleted') {
      const choice = await api.confirmFileDeleted(doc.fileName)
      if (choice === 'recreate') {
        const mark = capturePending()
        const ok = await forceSaveDocument(doc, { silent })
        if (ok) settleConflictPending(mark)
        return ok
      }
      if (choice === 'save-as') {
        const mark = capturePending()
        const ok = await saveDocumentAs({ silent })
        if (ok) settleConflictPending(mark)
        return ok
      }
      saveStatus = 'idle'
      syncDirty()
      return false
    }

    const choice = await api.confirmFileConflict(doc.fileName)
    if (choice === 'overwrite') {
      const mark = capturePending()
      const ok = await forceSaveDocument(doc, { silent })
      if (ok) settleConflictPending(mark)
      return ok
    }
    if (choice === 'reload') {
      await loadFilePath(doc.path, { force: true })
      return false
    }
    if (choice === 'save-as') {
      const mark = capturePending()
      const ok = await saveDocumentAs({ silent })
      if (ok) settleConflictPending(mark)
      return ok
    }
    saveStatus = 'idle'
    syncDirty()
    return false
  } catch (error) {
    setSaveStatus('error')
    toast?.error(`无法处理保存冲突：${error?.message || error}`)
    return false
  }
}

/** 用户明确选择覆盖后写入；内容在写入期间又变化时回到 update 循环 */
async function forceSaveDocument(doc, { silent = false } = {}) {
  const content = doc.content
  let result
  try {
    result = await api.saveFile({
      filePath: doc.path,
      content,
      mode: 'overwrite',
      encoding: doc.encoding || 'utf8',
    })
  } catch (error) {
    setSaveStatus('error')
    toast?.error(`保存失败：${error?.message || error}`)
    return false
  }
  if (!result || !result.ok) {
    setSaveStatus('error')
    toast?.error(result?.error || '保存失败')
    return false
  }
  if (state.doc !== doc) return true
  doc.baseVersion = result.version
  rememberSelfWrite(result.version)
  if (doc.content === content) {
    doc.savedContent = content
    saveStatus = 'idle'
    syncDirty()
    tree?.setCurrentFile(doc.path)
    syncActiveFileWatch(doc.path)
    if (!silent) toast?.success('已保存')
    return true
  }
  return runSaveLoop({ silent })
}

async function saveDocumentAs({ silent = false } = {}) {
  if (!state.doc) return false
  const doc = state.doc
  const content = doc.content
  let picked
  try {
    picked = await api.saveFileAs(suggestedSavePath())
  } catch (error) {
    toast?.error(`另存为失败：${error?.message || error}`)
    return false
  }
  if (!picked || picked.canceled || !picked.path) return false

  setSaveStatus('saving')
  let result
  try {
    result = await api.saveFile({
      filePath: picked.path,
      content,
      mode: 'overwrite',
      encoding: doc.encoding || 'utf8',
    })
  } catch (error) {
    setSaveStatus('error')
    toast?.error(`保存失败：${error?.message || error}`)
    return false
  }
  if (!result || !result.ok) {
    setSaveStatus('error')
    toast?.error(result?.error || '保存失败')
    return false
  }

  const newPath = result.path || picked.path
  if (state.doc === doc) {
    doc.path = newPath
    doc.fileName = api.basename(newPath)
    doc.baseVersion = result.version
    rememberSelfWrite(result.version)
    preview?.setBaseDir(api.dirname(newPath))
    liveEditor?.refresh?.()
    if (doc.content === content) {
      doc.savedContent = content
    }
    // 当前文档已换到新路径：旧路径保存期间暂存的外部变更作废，旧的变更提示条也不再适用
    pendingFileChange = null
    hideFileChangeBar()
    saveStatus = 'idle'
    syncDirty()
    tree?.setCurrentFile(newPath)
    syncActiveFileWatch(newPath)
    void tree?.refresh?.()
  }
  if (!silent) toast?.success('已保存')
  await rememberRecent('file', newPath)
  return true
}

// ---------------------------------------------------------------------------
// 外部变更提示（P1）
// ---------------------------------------------------------------------------

function syncActiveFileWatch(targetPath) {
  try {
    const pending = api.setActiveFile?.(targetPath || null)
    if (pending && typeof pending.catch === 'function') pending.catch(() => {})
  } catch (error) {
    console.warn('[MoDex] 设置当前文件监听失败', error)
  }
}

function showFileChangeBar(kind, version) {
  fileChange = { kind, version: version || null }
  const bar = $('#file-change-bar')
  if (!bar) return
  bar.hidden = false
  bar.dataset.kind = kind
  const text = $('#file-change-text')
  if (text) {
    text.textContent = kind === 'deleted' ? '此文件已从磁盘删除' : '此文件已在磁盘上被修改'
  }
  const reload = bar.querySelector('[data-file-change="reload"]')
  const keep = bar.querySelector('[data-file-change="keep"]')
  const recreate = bar.querySelector('[data-file-change="recreate"]')
  if (reload) reload.hidden = kind === 'deleted'
  if (keep) keep.hidden = kind === 'deleted'
  if (recreate) recreate.hidden = kind !== 'deleted'
}

function hideFileChangeBar() {
  fileChange = null
  const bar = $('#file-change-bar')
  if (bar) bar.hidden = true
}

async function reloadExternalFile(doc) {
  const ok = await loadFilePath(doc.path, { force: true })
  if (ok) toast?.success('已重新加载磁盘上的修改')
  hideFileChangeBar()
}

/** 记录保存期间收到的外部变更（只保留当前文档的最新事件）：saveChain 结束后统一重放 */
function rememberPendingFileChange(payload) {
  pendingFileChange = { ...payload }
  pendingFileChangeSeq += 1
}

/** 保存链结束后重放暂存的外部变更（仅当前文档；切换 / 关闭文档时 pending 已清空） */
async function replayPendingFileChange() {
  try {
    while (pendingFileChange && !saveChain) {
      const pending = pendingFileChange
      pendingFileChange = null
      const doc = state.doc
      if (!doc || !doc.path || !pending || !pending.path) continue
      if (normalizeForCompare(doc.path) !== normalizeForCompare(pending.path)) continue
      await applyExternalFileChange(pending, doc, { replayed: true })
    }
  } catch (error) {
    console.warn('[MoDex] 重放外部文件变更失败', error)
  }
}

/**
 * 处理（或重放）一条外部文件变更：
 * - 保存期间收到的事件先由 handleExternalFileChange 暂存，保存链结束后以 replayed=true 重放；
 * - 重放 deleted 时先用 api.pathInfo 复核文件是否存在：若保存已把它重新写出，则按「已修改（无版本）」
 *   处理（干净文档重载、脏文档提示条），避免误报「已从磁盘删除」；
 * - 常规决策（自身写入 / 基准版本 / 干净或脏文档）交给纯函数 resolveExternalChangeAction。
 */
async function applyExternalFileChange(payload, doc, { replayed = false } = {}) {
  if (!doc || !doc.path || !payload || !payload.path) return
  if (state.doc !== doc) return
  if (normalizeForCompare(doc.path) !== normalizeForCompare(payload.path)) return

  const kind = payload.kind === 'deleted' ? 'deleted' : 'changed'
  let version = payload.version || null
  let exists = null
  if (kind === 'deleted' && replayed) {
    let info = null
    try {
      info = await api.pathInfo?.(payload.path)
    } catch (error) {
      console.warn('[MoDex] 重放外部删除事件时检查文件存在性失败', error)
    }
    if (state.doc !== doc) return
    if (saveChain) {
      // 复核期间又开始了新的保存：留给新的保存链结束后重放（不覆盖已更新的 pending）
      if (!pendingFileChange) rememberPendingFileChange(payload)
      return
    }
    exists = Boolean(info && info.ok && info.exists)
    if (exists) version = null
  }

  const action = resolveExternalChangeAction(
    { kind, version },
    { dirty: doc.dirty, baseVersionHash: doc.baseVersion?.hash || '' },
    { exists, selfWrittenHashes }
  )
  if (action === 'deleted') {
    showFileChangeBar('deleted', null)
    return
  }
  if (action === 'hide') {
    hideFileChangeBar()
    return
  }
  if (action === 'reload') {
    await reloadExternalFile(doc)
    return
  }
  showFileChangeBar('changed', version)
}

function handleExternalFileChange(payload = {}) {
  const doc = state.doc
  if (!doc || !doc.path || !payload.path) return
  if (normalizeForCompare(doc.path) !== normalizeForCompare(payload.path)) return
  // 保存进行中：主进程按哈希去重后不会补发，这里先记下，等保存链结束后统一重放；
  // 真正的版本冲突 / 文件被删仍由主进程的迟到校验在保存中返回 CONFLICT 处理，不会在这里抢先改文档。
  if (saveChain) {
    rememberPendingFileChange(payload)
    return
  }
  void applyExternalFileChange(payload, doc).catch((error) => {
    console.warn('[MoDex] 处理外部文件变更失败', error)
  })
}

async function onFileChangeBarClick(event) {
  const button = event.target instanceof Element ? event.target.closest('[data-file-change]') : null
  if (!button) return
  const action = button.dataset.fileChange
  const doc = state.doc
  if (!doc) {
    hideFileChangeBar()
    return
  }
  if (action === 'dismiss' || action === 'keep') {
    hideFileChangeBar()
    return
  }
  if (action === 'reload') {
    hideFileChangeBar()
    await loadFilePath(doc.path, { force: true })
    return
  }
  if (action === 'save-as') {
    hideFileChangeBar()
    await saveDocumentAs()
    return
  }
  if (action === 'recreate') {
    hideFileChangeBar()
    await forceSaveDocument(doc, {})
  }
}

async function closeDocument() {
  if (!state.doc) return
  if (!(await autoSaveBeforeLeave())) return
  documentLoads.invalidate()
  resetToWelcome()
}

async function handleCloseRequested() {
  try {
    const canClose = await autoSaveBeforeLeave()
    if (canClose) {
      api.requestClose?.()
    } else {
      // 自动保存被取消或失败：解除主进程关闭锁，窗口保持打开
      api.cancelClose?.()
    }
  } catch (error) {
    toast?.error(`自动保存失败：${error?.message || error}`)
    api.cancelClose?.()
  }
}

// ---------------------------------------------------------------------------
// 文件树回调（删除 / 重命名 / 最近列表）
// ---------------------------------------------------------------------------

async function handleBeforeDelete(targetPath) {
  const docPath = state.doc?.path
  if (!docPath || !isSameOrInside(docPath, targetPath)) return true
  if (!state.doc?.dirty) return true
  return confirmUnsavedIfNeeded()
}

/**
 * 重命名回调：既可能是文件自身改名，也可能是**父目录**改名。
 * 两种情况都要把当前文档路径迁移到新位置，否则之后保存会写回旧路径。
 */
function handleRenamed(oldPath, newPath, name) {
  const docPath = state.doc?.path
  if (docPath) {
    const nextPath = rebasePath(docPath, oldPath, newPath)
    if (nextPath) {
      state.doc.path = nextPath
      // 只有文件自身被改名时才换文件名；父目录改名时文件名保持不变
      if (normalizeForCompare(docPath) === normalizeForCompare(oldPath)) {
        state.doc.fileName = name || api.basename(nextPath)
      }
      preview?.setBaseDir(api.dirname(nextPath))
      liveEditor?.refresh?.()
      updateDocUi()
      tree?.setCurrentFile(nextPath)
      syncActiveFileWatch(nextPath)
    }
  }
  state.recentFiles = state.recentFiles.map((item) => rebasePath(item, oldPath, newPath) || item)
  renderRecent()
}

function handleDeleted(targetPath) {
  if (state.doc?.path && isSameOrInside(state.doc.path, targetPath)) resetToWelcome()
  state.recentFiles = state.recentFiles.filter((item) => !isSameOrInside(item, targetPath))
  renderRecent()
}

async function rememberRecent(kind, targetPath) {
  if (!targetPath) return
  const key = kind === 'file' ? 'recentFiles' : 'recentFolders'
  const list = state[key].filter(
    (item) => normalizeForCompare(item) !== normalizeForCompare(targetPath)
  )
  list.unshift(targetPath)
  state[key] = list.slice(0, 10)
  renderRecent()
  try {
    await api.addRecent(kind, targetPath)
  } catch (error) {
    console.warn('[MoDex] 记录最近列表失败', error)
  }
}

async function clearRecent(kind) {
  try {
    await api.clearRecent(kind)
  } catch (error) {
    toast?.error(`清空最近记录失败：${error?.message || error}`)
    return
  }
  if (kind !== 'folder') state.recentFiles = []
  if (kind !== 'file') state.recentFolders = []
  renderRecent()
  toast?.success('已清空最近记录')
}

function safeBasename(path) {
  try {
    return api.basename(path)
  } catch {
    return path
  }
}

function safeDirname(path) {
  try {
    return api.dirname(path)
  } catch {
    return ''
  }
}

function renderRecentList(container, list, action, kind) {
  if (!container) return
  container.replaceChildren()
  if (!list.length) {
    container.append(
      el('li', {
        className: 'recent-empty',
        text: kind === 'file' ? '暂无最近文件' : '暂无最近文件夹',
      })
    )
    return
  }
  for (const targetPath of list) {
    const button = el('button', {
      type: 'button',
      className: 'recent-item',
      title: targetPath,
      dataset: { action, recentPath: targetPath },
    })
    button.append(
      el('span', {
        className: 'recent-icon',
        html: kind === 'file' ? icons.fileMd : icons.folder,
      })
    )
    const text = el('span', { className: 'recent-text' })
    text.append(
      el('span', { className: 'recent-name', text: safeBasename(targetPath) }),
      // 只显示所在目录名，避免长路径被截断成无信息片段；完整路径在 button 的 title 中
      el('span', { className: 'recent-dir', text: safeBasename(safeDirname(targetPath)) || safeDirname(targetPath) })
    )
    button.append(text)
    container.append(el('li', {}, button))
  }
}

function renderRecent() {
  renderRecentList(ui.recentFiles, state.recentFiles, 'recent-file', 'file')
  renderRecentList(ui.recentFolders, state.recentFolders, 'recent-folder', 'folder')
}

// ---------------------------------------------------------------------------
// 动作单点分发（按钮 / 菜单 / 快捷键共用）
// ---------------------------------------------------------------------------

async function dispatch(action) {
  const handler = ACTION_HANDLERS[action]
  if (!handler) return
  const now = performance.now()
  if (lastAction.name === action && now - lastAction.at < 220) return
  lastAction = { name: action, at: now }
  try {
    await handler()
  } catch (error) {
    console.error(`[MoDex] 动作执行失败：${action}`, error)
    toast?.error(`操作失败：${error?.message || action}`)
  }
}

// ---------------------------------------------------------------------------
// 应用菜单（单条导航栏：文件 / 编辑 / 视图 / 帮助）
// ---------------------------------------------------------------------------

function findAppMenuDef(kind) {
  return APP_MENU_DEFS.find((def) => def.id === kind) || null
}

function updateAppMenuButtons() {
  for (const button of $$('[data-app-menu]')) {
    const open = button.dataset.appMenu === appMenuOpenKind
    button.classList.toggle('is-open', open)
    button.setAttribute('aria-expanded', String(open))
  }
}

/** 下拉被关闭（点击项 / 外部 / Esc）时同步按钮状态；记录关闭时间用于切换判定 */
function handleAppMenuClosed() {
  closeAppSubmenu()
  if (appMenuOpenKind) {
    lastClosedAppMenu = { kind: appMenuOpenKind, at: performance.now() }
  }
  appMenuOpenKind = null
  updateAppMenuButtons()
}

function closeAppMenu() {
  appMenus?.close()
}

function buildAppMenuItems(def) {
  return def.items.map((item) => {
    if (item.separator) return { separator: true }
    return {
      label: item.label,
      hint: item.hint,
      menuKey: item.menuKey,
      hasSubmenu: Boolean(item.hasSubmenu),
      onSelect: () => {
        if (item.action) void dispatch(item.action)
        else if (item.command) void runMenuCommand(item.command)
      },
    }
  })
}

function openAppMenu(kind) {
  const def = findAppMenuDef(kind)
  const button = $(`[data-app-menu="${kind}"]`)
  if (!def || !button || !appMenus) return
  menus?.close()
  const rect = button.getBoundingClientRect()
  appMenus.open(rect.left, rect.bottom + 2, buildAppMenuItems(def))
  appMenuOpenKind = kind
  lastClosedAppMenu = { kind: '', at: 0 }
  updateAppMenuButtons()
}

function toggleAppMenu(kind) {
  if (!findAppMenuDef(kind)) return
  if (appMenuOpenKind === kind) {
    closeAppMenu()
    return
  }
  const now = performance.now()
  // 真实鼠标点击：pointerdown 已先关闭下拉，随后的 click 不应重新打开
  if (!appMenuOpenKind && lastClosedAppMenu.kind === kind && now - lastClosedAppMenu.at < 320) {
    lastClosedAppMenu = { kind: '', at: 0 }
    return
  }
  openAppMenu(kind)
}

// ---------------------------------------------------------------------------
// 视图 → 预览样式（二级面板，选择器与 e2e 约定一致）
// ---------------------------------------------------------------------------

/** 重建 #app-submenu 内容（7 套样式 + 当前选中 ✓） */
function buildAppPreviewSubmenu() {
  const submenu = $('#app-submenu')
  if (!submenu) return
  submenu.replaceChildren()
  for (const option of PREVIEW_STYLE_OPTIONS) {
    const checked = option.id === state.previewStyle
    const row = el('li', { className: 'ctx-row', dataset: { styleId: option.id } })
    if (checked) row.dataset.checked = 'true'
    const button = el('button', { type: 'button', className: 'ctx-item', role: 'menuitemradio' })
    button.setAttribute('aria-checked', String(checked))
    button.append(
      el('span', { className: 'ctx-check', text: checked ? '✓' : '', 'aria-hidden': 'true' }),
      el('span', { className: 'ctx-label', text: option.label })
    )
    row.append(button)
    submenu.append(row)
  }
}

function openAppSubmenu(triggerRow) {
  const submenu = $('#app-submenu')
  const menu = $('#app-menu')
  if (!submenu || !menu || !triggerRow) return
  // 防御：父菜单已关闭时（例如残留的隐藏菜单行被悬停），不允许单独打开二级面板
  if (!appMenuOpenKind || menu.hidden) {
    closeAppSubmenu()
    return
  }
  buildAppPreviewSubmenu()
  submenu.hidden = false
  submenu.style.left = '0px'
  submenu.style.top = '0px'
  const trigger = triggerRow.getBoundingClientRect()
  const panel = submenu.getBoundingClientRect()
  let left = trigger.right + 2
  if (left + panel.width > window.innerWidth - 6) {
    left = Math.max(6, trigger.left - panel.width - 2)
  }
  const top = Math.max(6, Math.min(trigger.top - 4, window.innerHeight - panel.height - 6))
  submenu.style.left = `${left}px`
  submenu.style.top = `${top}px`
  appSubmenuOpen = true
}

function closeAppSubmenu() {
  const submenu = $('#app-submenu')
  if (submenu) submenu.hidden = true
  appSubmenuOpen = false
}

function onAppSubmenuClick(event) {
  const source = event.target instanceof Element ? event.target : null
  const row = source?.closest('#app-submenu li[data-style-id]')
  if (!row) return
  event.preventDefault()
  const style = row.dataset.styleId
  closeAppSubmenu()
  closeAppMenu()
  selectPreviewStyle(style)
}

function activeElementInside(selector) {
  const active = document.activeElement
  return active instanceof Element ? Boolean(active.closest(selector)) : false
}

/**
 * 编辑类命令按焦点所在编辑面分发：
 * - 实时渲染编辑器：走 CodeMirror 自己的撤销 / 重做 / 全选；
 * - textarea 编辑器：走 textarea 控制器（保留原生撤销栈）；
 * - 其它输入框：回退 document.execCommand，保持原有原生编辑行为。
 */
function performEditCommand(command) {
  if (command !== 'undo' && command !== 'redo' && command !== 'selectAll') return false
  if (activeElementInside('#live-editor') && liveEditor) {
    if (command === 'undo') return Boolean(liveEditor.undo?.())
    if (command === 'redo') return Boolean(liveEditor.redo?.())
    return Boolean(liveEditor.selectAll?.())
  }
  const active = document.activeElement
  if (active && active.id === 'editor' && textEditor) {
    if (command === 'undo') return Boolean(textEditor.undo?.())
    if (command === 'redo') return Boolean(textEditor.redo?.())
    return Boolean(textEditor.selectAll?.())
  }
  try {
    return document.execCommand(command)
  } catch {
    return false
  }
}

/** 原生 role / 窗口类命令统一走 IPC；旧 preload 下做编辑命令兜底 */
async function runMenuCommand(command) {
  try {
    if (
      (command === 'undo' || command === 'redo' || command === 'selectAll') &&
      (activeElementInside('#live-editor') || activeElementInside('#editor'))
    ) {
      performEditCommand(command)
      return
    }
    if (typeof api?.runMenuCommand === 'function') {
      const result = await api.runMenuCommand(command)
      if (result && result.ok === false) toast?.error('菜单命令执行失败')
      return
    }
    const editorCommands = {
      undo: 'undo',
      redo: 'redo',
      cut: 'cut',
      copy: 'copy',
      paste: 'paste',
      selectAll: 'selectAll',
    }
    if (editorCommands[command]) {
      document.execCommand(command)
      return
    }
    toast?.error('当前版本暂不支持该操作')
  } catch (error) {
    toast?.error(`菜单命令执行失败：${error?.message || error}`)
  }
}

function onDocumentClick(event) {
  const source = event.target instanceof Element ? event.target : null
  if (!source) return

  const appMenuButton = source.closest('[data-app-menu]')
  if (appMenuButton) {
    event.preventDefault()
    toggleAppMenu(appMenuButton.dataset.appMenu)
    return
  }
  // 点击下拉之外的位置关闭应用菜单（兼容合成 click 事件）；二级面板也一起关闭
  if (appMenuOpenKind && !source.closest('#app-menu') && !source.closest('#app-submenu')) {
    closeAppMenu()
  } else if (!appMenuOpenKind && appSubmenuOpen && !source.closest('#app-submenu')) {
    // 兜底：父菜单已关闭但二级面板孤立残留时，任何外部点击都应关闭它
    closeAppSubmenu()
  }

  const target = source.closest('[data-action]')
  if (!target) return
  const action = target.dataset.action
  if (action === 'recent-file' || action === 'recent-folder') {
    event.preventDefault()
    void (action === 'recent-file'
      ? openRecentFile(target.dataset.recentPath)
      : openRecentFolder(target.dataset.recentPath))
    return
  }
  if (action === 'clear-recent') {
    event.preventDefault()
    void clearRecent(target.dataset.kind || 'all')
    return
  }
  const mapped = DOM_ACTIONS[action]
  if (!mapped) return
  event.preventDefault()
  void dispatch(mapped)
}

// ---------------------------------------------------------------------------
// 全局快捷键（键盘是快捷键唯一拥有者；菜单只发 onMenuAction）
// ---------------------------------------------------------------------------

function onGlobalKeydown(event) {
  const mod = event.ctrlKey || event.metaKey
  if (!mod) {
    if (event.key === 'Escape') {
      // 设置页打开时 Esc 由 settings.js 的 window capture 统一处理（清空搜索 / 返回 / 关闭），
      // 这里直接返回，避免一次按键同时关掉后台浮层或与设置页重复响应。
      if (settingsPage?.isOpen?.()) return
      if (appMenuOpenKind) {
        closeAppMenu()
        // Esc 关闭不参与「pointerdown 先关、click 不重开」的防抖窗口，允许立即重新打开
        lastClosedAppMenu = { kind: '', at: 0 }
        event.preventDefault()
        return
      }
      if (appSubmenuOpen) {
        closeAppSubmenu()
        event.preventDefault()
        return
      }
      if (menus?.isOpen) {
        menus.close()
        event.preventDefault()
        return
      }
      if (editor?.isFindOpen()) {
        editor.closeFind()
        event.preventDefault()
      }
    }
    return
  }
  const active = document.activeElement
  const activeElement = active instanceof Element ? active : null
  const inTextEditor = Boolean(active && active.id === 'editor')
  const inLiveEditor = Boolean(activeElement && activeElement.closest('#live-editor'))
  const editorFocused = inTextEditor || inLiveEditor
  const inputLike =
    event.target instanceof Element &&
    (event.target.tagName === 'INPUT' ||
      (event.target.tagName === 'TEXTAREA' && !editorFocused) ||
      (event.target.isContentEditable && !inLiveEditor))

  // 快捷键映射来自默认表 + 用户在设置页的覆盖（P2，见 shortcuts.js）
  const shortcutMap = resolveShortcuts(state.settings.shortcuts)
  const action = resolveShortcutAction(shortcutMap, event)

  // 设置页是模态层：只放行「打开 / 关闭设置」（app:settings）；其余应用级动作（含用户自定义组合）
  // 直接返回，且不 preventDefault，保留 Ctrl+C / Ctrl+V / Ctrl+Z 等默认编辑行为。
  // settings.js 的 capture 已对其余 Ctrl/Meta 组合 stopPropagation，这里是事件直接派发到 window 时的兜底。
  if (settingsPage?.isOpen?.() && !isShortcutAllowedInSettings(action)) return

  // 查找栏 / 行内输入框内只放行安全的全局动作（保存 / 打开 / 新建 / AI / 设置）
  if (inputLike) {
    if (event.key === 'Escape') {
      if (editor?.isFindOpen()) {
        editor.closeFind()
        event.preventDefault()
      }
      return
    }
    if (action && ALLOWED_SHORTCUTS_IN_INPUT.has(action)) {
      event.preventDefault()
      void dispatch(action)
    }
    return
  }

  if (action) {
    event.preventDefault()
    void dispatch(action)
    return
  }

  // 兼容历史行为：编辑器外 Ctrl+B 切换侧栏（编辑器内的 Ctrl+B 由 editor.js 处理为加粗；
  // 该组合不进入自定义表，避免抢占编辑器内置快捷键）
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'b') {
    if (editorFocused) return
    event.preventDefault()
    void dispatch('view:toggle-sidebar')
  }
}

const ACTION_HANDLERS = {
  'file:new': newDocument,
  'file:open': openFileDialog,
  'file:open-folder': openFolderDialog,
  'file:save': () => saveDocument(),
  'file:save-as': () => saveDocumentAs(),
  'file:close': closeDocument,
  'edit:find': () => {
    if (state.doc) editor?.openFind()
  },
  'view:edit': () => setViewMode('edit'),
  'view:split': () => setViewMode('split'),
  'view:preview': () => setViewMode('preview'),
  'view:live': () => setViewMode('live'),
  'edit:undo': () => performEditCommand('undo'),
  'edit:redo': () => performEditCommand('redo'),
  'edit:select-all': () => performEditCommand('selectAll'),
  'view:toggle-sidebar': toggleSidebar,
  'view:theme-toggle': toggleTheme,
  'view:zoom-in': () => zoomFont(1),
  'view:zoom-out': () => zoomFont(-1),
  'view:zoom-reset': () => zoomFont(0),
  'tree:new-file': () => tree?.startCreate('file'),
  'tree:new-folder': () => tree?.startCreate('folder'),
  'tree:refresh': () => tree?.refresh(),
  'ai:toggle': () => aiPanel?.toggle(),
  'app:settings': () => settingsPage?.toggle(),
  'app:settings-shortcuts': () => settingsPage?.open('shortcuts'),
  'app:settings-about': () => settingsPage?.open('about'),
}

// ---------------------------------------------------------------------------
// 布局拖拽 / 事件绑定 / 模块初始化
// ---------------------------------------------------------------------------

function bindResizers() {
  let startWidth = state.settings.sidebarWidth
  makeDragResizer($('#sidebar-resizer'), {
    onStart: () => {
      startWidth = state.settings.sidebarWidth
    },
    onDrag: ({ dx }) => {
      state.settings.sidebarWidth = Math.round(clamp(startWidth + dx, 180, 520))
      applySidebarWidth()
    },
    onEnd: () => persistSettings({ sidebarWidth: state.settings.sidebarWidth }),
  })

  let panesWidth = 1
  let startRatio = state.splitRatio
  makeDragResizer($('#pane-resizer'), {
    onStart: () => {
      const panes = $('#panes')
      panesWidth = Math.max(1, panes ? panes.clientWidth : 1)
      startRatio = state.splitRatio
    },
    onDrag: ({ dx }) => {
      state.splitRatio = clamp(startRatio + dx / panesWidth, 0.25, 0.75)
      applySplitRatio()
    },
    onEnd: () => {
      try {
        localStorage.setItem(SPLIT_STORAGE_KEY, String(state.splitRatio))
      } catch (error) {
        console.warn('[MoDex] 保存分栏比例失败', error)
      }
    },
  })
}

const flushTreeRefresh = debounce(() => {
  const roots = [...pendingTreeRoots]
  pendingTreeRoots.clear()
  for (const root of roots) void tree?.refresh(root)
}, 300)

function scheduleTreeRefresh(root) {
  if (!root) return
  pendingTreeRoots.add(root)
  flushTreeRefresh()
}

function bindApiEvents() {
  try {
    api.onMenuAction?.((action) => {
      if (action) void dispatch(action)
    })
  } catch (error) {
    console.warn('[MoDex] 订阅菜单事件失败', error)
  }
  try {
    api.onTreeChanged?.((root) => {
      if (!root) return
      if (
        !state.rootFolders.some(
          (item) => normalizeForCompare(item) === normalizeForCompare(root)
        )
      ) {
        return
      }
      // 主进程按根推送变化：只刷新对应根
      scheduleTreeRefresh(root)
    })
  } catch (error) {
    console.warn('[MoDex] 订阅文件树变化失败', error)
  }
  try {
    api.onFileChanged?.((payload) => handleExternalFileChange(payload))
  } catch (error) {
    console.warn('[MoDex] 订阅文件变更失败', error)
  }
  try {
    api.onCloseRequested?.(() => {
      void handleCloseRequested()
    })
  } catch (error) {
    console.warn('[MoDex] 订阅关闭请求失败', error)
  }
  try {
    api.onOpenPath?.((targetPath) => {
      void handleExternalOpen(targetPath)
    })
  } catch (error) {
    console.warn('[MoDex] 订阅外部打开请求失败', error)
  }
}

function wireEvents() {
  document.addEventListener('click', onDocumentClick)
  window.addEventListener('keydown', onGlobalKeydown)
  $('#app-submenu')?.addEventListener('click', onAppSubmenuClick)
  $('#file-change-bar')?.addEventListener('click', onFileChangeBarClick)
  const editorInput = $('#editor')
  for (const eventName of ['select', 'keyup', 'mouseup', 'focus']) {
    editorInput?.addEventListener(eventName, () => scheduleAiContextRefresh())
  }
  // 预览模式下用鼠标在预览区选中文字，也要刷新 AI 面板的选区状态（textarea 此时是隐藏的）；
  // 面板的 refreshContext 会顺带定位「添加到对话」浮动按钮
  const previewPane = $('#preview-pane')
  for (const eventName of ['mouseup', 'keyup']) {
    previewPane?.addEventListener(eventName, () => scheduleAiContextRefresh())
  }
  // 滚动时选区位置变化：先隐藏浮动按钮，等下一次 mouseup / 键盘操作再重新定位
  editorInput?.addEventListener('scroll', () => aiPanel?.updateSelectionAction?.(null, { hide: true }))
  previewPane?.addEventListener('scroll', () => aiPanel?.updateSelectionAction?.(null, { hide: true }))
  // 实时渲染编辑器的滚动发生在内部 cm-scroller 上，用捕获阶段监听；右键菜单与选区上下文刷新
  const liveHost = $('#live-editor')
  liveHost?.addEventListener('scroll', () => aiPanel?.updateSelectionAction?.(null, { hide: true }), true)
  liveHost?.addEventListener('contextmenu', openEditorContextMenu)
  // 编辑器右键：原生编辑命令 + AI 指令（textarea 默认菜单替换为自绘，与侧栏/应用菜单一致）
  editorInput?.addEventListener('contextmenu', openEditorContextMenu)
  // 拖文件到编辑器之外（预览 / 侧栏 / 空白处）：阻止 Chromium 默认的「导航到文件」，
  // 图片交给编辑器同一套插入逻辑，其它文件忽略
  document.addEventListener('dragover', (event) => {
    if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files')) event.preventDefault()
  })
  document.addEventListener('drop', (event) => {
    if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes('Files')) return
    event.preventDefault()
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('#editor, #live-editor')) return // 编辑器自己处理
    const files = collectImageFiles(event.dataTransfer)
    if (files.length && state.doc) void handleImagesPasted(files, null)
  })
  bindResizers()
  bindApiEvents()
  const media = window.matchMedia?.('(prefers-color-scheme: dark)')
  if (media && typeof media.addEventListener === 'function') {
    media.addEventListener('change', () => {
      if (state.settings.theme === 'system') applyTheme(resolveTheme('system'))
    })
  }
}

function initLiveEditorController() {
  const host = $('#live-editor')
  if (!host) throw new Error('缺少 #live-editor 元素')
  return createLiveEditor({
    parent: host,
    initialContent: '',
    markdown: { parse: parseMarkdown, renderTokens: renderMarkdownTokens },
    processHtml: (container) =>
      processMarkdownImages(container, {
        baseDir: state.doc?.path ? safeDirname(state.doc.path) : null,
        api,
      }),
    collectImageFiles,
    hasImageItem,
    getTabSize: () => (Number(state.settings.tabSize) === 4 ? 4 : 2),
    getWordWrap: () => state.settings.wordWrap !== false,
    onContentChange: (text) => handleContentChange(text),
    onCursorChange: (line, column) => {
      if (ui.statusPos) ui.statusPos.textContent = `行 ${line}, 列 ${column}`
      scheduleAiContextRefresh()
    },
    onImagesPasted: (images, target) => {
      void handleImagesPasted(images, target)
    },
  })
}

function initModules() {
  textEditor = initEditor(ctx)
  try {
    liveEditor = initLiveEditorController()
  } catch (error) {
    console.error('[MoDex] 实时渲染编辑器初始化失败', error)
    liveEditor = null
  }
  if (state.viewMode === 'live' && !liveEditor) {
    state.viewMode = 'split'
    applyViewMode()
  }
  findBar = createFindBar({
    getText: () => state.doc?.content ?? '',
    getSelection: () => editor?.getSelection?.() || textEditor?.getSelection?.() || { start: 0, end: 0, text: '' },
    selectRange: (start, end, options) => editor?.selectRange?.(start, end, options),
    focusEditor: () => editor?.focus?.(),
  })
  editor = createEditorProxy({
    getActive: () => (state.viewMode === 'live' && liveEditor ? liveEditor : textEditor),
    overrides: {
      openFind: () => findBar?.open(),
      closeFind: () => findBar?.close(),
      isFindOpen: () => Boolean(findBar?.isOpen?.()),
      getFindInfo: () => findBar?.getInfo?.(),
    },
  })
  preview = initPreview(ctx)
  tree = initTree(ctx)
}

/** 打开设置页前收起其它浮层，避免 Esc / 点击被多个层同时处理 */
function closeFloatingPanels() {
  closeAppMenu()
  closeAppSubmenu()
  try {
    menus?.close()
  } catch (error) {
    console.warn('[MoDex] 关闭右键菜单失败', error)
  }
  if (editor?.isFindOpen?.()) editor.closeFind()
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------

function cacheUi() {
  ui.docTitle = $('#doc-title')
  ui.docDir = $('#doc-dir')
  ui.docDirty = $('#doc-dirty')
  ui.statusPath = $('#status-path')
  ui.statusPos = $('#status-position')
  ui.statusWords = $('#status-words')
  ui.statusSave = $('#status-save')
  ui.statusMode = $('#status-mode')
  ui.statusVersion = $('#status-version')
  ui.themeButton = $('[data-action="theme-toggle"]')
  ui.themeIcon = $('#theme-icon')
  ui.recentFiles = $('#recent-files')
  ui.recentFolders = $('#recent-folders')
}

function fillStaticIcons() {
  for (const node of $$('[data-icon]')) {
    const name = node.dataset.icon
    if (name && icons[name]) node.innerHTML = icons[name]
  }
}

function showFatalError(error) {
  const message = error && error.message ? String(error.message) : String(error)
  let box = $('#fatal-error')
  if (!box) {
    box = el('div', { id: 'fatal-error' })
    document.body.append(box)
  }
  box.replaceChildren(
    el('h2', { text: 'MoDex 启动失败' }),
    el('p', { text: '渲染进程初始化时发生错误。请重启应用；若问题持续存在，请反馈以下信息。' }),
    el('pre', { text: message })
  )
}

async function boot() {
  appEl = $('#app')
  if (!appEl) throw new Error('缺少 #app 根元素')
  cacheUi()
  fillStaticIcons()
  toast = createToastSystem($('#toasts'))
  menus = createContextMenu($('#context-menu'))
  appMenus = createContextMenu($('#app-menu'), {
    onClose: () => handleAppMenuClosed(),
    // 二级面板属于菜单内部，点击/操作时父菜单保持打开
    isInside: (target) => Boolean(target && target.closest && target.closest('#app-submenu')),
    onItemHover: (item, row) => {
      // 悬停「预览样式」立即展开二级面板；悬停普通项收起
      if (item.hasSubmenu) openAppSubmenu(row)
      else closeAppSubmenu()
    },
    onSubmenu: (item, row) => {
      // 点击「预览样式」始终展开（悬停已展开时点击不会误关闭）
      if (item.menuKey === 'preview-style') openAppSubmenu(row)
    },
  })
  // 右键菜单、应用菜单、二级面板与工具栏入口都不抢焦点：点击「撤销 / 复制 / 全选」等编辑命令时
  // 编辑器必须保持 activeElement，否则原生命令会落到按钮上（与既有右键菜单行为一致）。
  // 只阻止 mousedown 的默认焦点转移，不阻止 pointerdown / click，菜单开关与外部点击关闭不受影响。
  keepFocusOnMousedown([
    $('#context-menu'),
    $('#app-menu'),
    $('#app-submenu'),
    ...$$('[data-app-menu]'),
  ])
  if (!api || typeof api.bootstrap !== 'function') {
    throw new Error('window.api 未注入，请确认 preload 已加载')
  }
  let info = null
  try {
    info = await api.bootstrap()
  } catch (error) {
    throw new Error(`读取启动信息失败：${error?.message || error}`)
  }
  state.paths = info?.paths || {}
  state.appVersion = info?.appVersion || api.appVersion || '1.0.0'
  if (ui.statusVersion) {
    ui.statusVersion.hidden = false
    ui.statusVersion.textContent = `v${state.appVersion}`
    ui.statusVersion.title = `MoDex ${state.appVersion}`
  }
  state.recentFiles = Array.isArray(info?.recentFiles) ? info.recentFiles.slice(0, 10) : []
  state.recentFolders = Array.isArray(info?.recentFolders) ? info.recentFolders.slice(0, 10) : []
  Object.assign(state.settings, DEFAULT_SETTINGS, info?.settings || {})
  applySettings()
  initModules()
  applyEditorFont()
  applyEditorTabSize()
  applyWordWrap()
  applyPreviewWidth()
  wireEvents()
  renderRecent()
  updateDocUi()
  reportDirty(false)
  aiPanel = initAiPanel({
    api,
    toast,
    persistSettings,
    getSettings: () => state.settings,
    getDocumentContext: getAiDocumentContext,
    getEditorSelectionRect: () =>
      state.viewMode === 'live' ? liveEditor?.getSelectionRect?.() || null : null,
    applyAiResult,
    undoEditor: () => editor?.undo?.(),
    // 旧 AI 设置弹窗已迁移到设置页：面板内所有「设置」入口走深链
    openSettings: (page) => settingsPage?.open(page),
    // 审阅态需要编辑区可见：预览模式先切回分栏
    onRequestEditView: () => {
      if (state.viewMode === 'preview') setViewMode('split')
    },
  })
  settingsPage = initSettings({
    api,
    toast,
    getSettings: () => state.settings,
    getAppVersion: () => state.appVersion,
    getPreviewStyles: () => PREVIEW_STYLE_OPTIONS,
    setThemePreference,
    setViewMode: (mode) => setViewMode(mode),
    setSidebarVisible: (visible) => setSidebarVisible(visible),
    setSidebarWidth,
    setFontSize,
    setPreviewStyle: (style) => selectPreviewStyle(style, { notify: false }),
    setEditorFont,
    setTabSize,
    setWordWrap,
    setPreviewSyncScroll,
    setPreviewWidth,
    setRestoreFoldersOnStartup,
    setStartupMode,
    getPaths: () => state.paths,
    getRecentSummary: () => ({ files: state.recentFiles.length, folders: state.recentFolders.length }),
    clearRecentAll: () => clearAllRecent(),
    reveal: (targetPath) => ctx.reveal(targetPath),
    persistSettings,
    applyImportedSettings,
    onAiSettingsChanged: () => aiPanel?.syncSettings?.(),
    onAiKeyChanged: () => aiPanel?.refreshAiState?.(),
    onAiSessionsChanged: () => aiPanel?.refreshSessions?.(),
    saveAiCommands,
    onBeforeOpen: closeFloatingPanels,
    openExternal: (url) => ctx.openExternal(url),
  })
  const initial = info?.initial || {}
  // 多根恢复：设置页「启动时恢复此前打开的文件夹」可关闭；命令行 initial.root 始终优先于欢迎页
  const startup = resolveStartupRoots(state.settings, initial.root)
  if (startup.mode === 'restore') {
    await replaceRoots(startup.roots, startup.active)
  } else if (startup.mode === 'initial') {
    // initial.root 仍按命令行参数打开；失败时清掉 applySettings 写入的持久化运行时根，保持侧栏 / getState 一致
    const opened = await openRoot(startup.initialRoot)
    if (!opened) clearRuntimeRootFolders()
  } else {
    // 未恢复任何根（关闭了启动恢复且无 initial.root）：applySettings 已把持久化 openFolders 写入 state，
    // 但侧栏树实际为空；清空运行时状态并同步 UI / 监听，settings.openFolders 持久值保留以便以后重新开启。
    clearRuntimeRootFolders()
  }
  if (initial.file) {
    await loadFilePath(initial.file, { force: true })
  } else if (state.settings.startupMode === 'last-file' && state.settings.lastFile) {
    // 启动时打开上次文件：失败（被删除 / 不可读）按现有 toast 提示处理，不阻塞启动
    await loadFilePath(state.settings.lastFile, { force: true })
  }
  aiPanel?.refreshContext?.()
  // 说明：settings.lastFolder 只用于填充最近列表与默认保存目录，不单独自动打开
}

async function start() {
  try {
    await boot()
  } catch (error) {
    console.error('[MoDex] 启动失败', error)
    showFatalError(error)
    try {
      toast?.error(`启动失败：${error?.message || error}`)
    } catch (innerError) {
      console.error('[MoDex] 显示启动错误失败', innerError)
    }
  } finally {
    readyResolve()
  }
}

// ---------------------------------------------------------------------------
// e2e 测试钩子
// ---------------------------------------------------------------------------

if (typeof window !== 'undefined') {
  const e2eHooks = {
    ready,
    getState() {
      return {
        filePath: state.doc?.path ?? null,
        fileName: state.doc?.fileName ?? '未命名.md',
        content: state.doc?.content ?? '',
        dirty: Boolean(state.doc?.dirty),
        viewMode: state.viewMode,
        theme: state.theme,
        previewStyle: state.previewStyle,
        rootFolders: state.rootFolders.slice(),
        activeFolder: state.activeFolder,
        sidebarVisible: state.sidebarVisible,
        wordCount: state.wordCount,
        treeFileCount: tree?.getFileCount?.() ?? 0,
        aiPanelMode: aiPanel?.getMode?.() ?? state.settings.aiPanelMode,
        aiPanelWidth: state.settings.aiPanelWidth,
        aiModel: state.settings.aiModel,
        aiIncludeContext: state.settings.aiIncludeContext,
        aiContextWindow: state.settings.aiContextWindow,
        aiMaxOutputTokens: state.settings.aiMaxOutputTokens,
        aiReasoningEffort: state.settings.aiReasoningEffort,
      }
    },
    async openPath(path) {
      // 测试钩子保持“直接打开”语义，但切换前同样执行自动保存（与真实切换入口一致）
      await loadFilePath(path)
    },
    async openRoot(path) {
      await openRoot(path)
    },
    async openRoots(paths) {
      await replaceRoots(Array.isArray(paths) ? paths : [])
    },
    async removeRoot(path) {
      removeRoot(path)
    },
    async setViewMode(mode) {
      setViewMode(mode, { persist: false })
    },
    async setTheme(theme) {
      applyTheme(theme === 'dark' ? 'dark' : 'light')
    },
    async setPreviewStyle(style) {
      selectPreviewStyle(style, { notify: false })
    },
    /** 测试钩子：设置当前编辑器选区（textarea / 实时渲染共用源码偏移） */
    async setSelection(start, end = start) {
      editor?.selectRange?.(start, end, { scroll: false })
    },
    async focusEditor() {
      editor?.focus?.()
    },
    async save() {
      await saveDocument({ silent: true })
    },
    /** 设置自定义 AI 指令：以主进程清洗后的结果为准，同步渲染层状态与面板指令列表 */
    async setAiCustomCommands(list) {
      return saveAiCommands(list)
    },
  }
  // 调试钩子只在 e2e / 自动保存验收模式暴露（主进程以 ?e2e=1 打开页面），普通运行不注册
  if (new URLSearchParams(window.location.search).get('e2e') === '1') {
    window.__qm = e2eHooks
  }
  ready.then(() => {
    document.documentElement.dataset.ready = '1'
  })
  start()
}
