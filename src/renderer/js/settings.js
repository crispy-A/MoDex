/**
 * MoDex · 设置页（渲染层）
 *
 * 设计见 docs/SETTINGS-PROPOSAL.md，视觉规范见 docs/CODEX-UI-DESIGN.md（设置页章节）。
 * 结构：左侧分区导航 + 右侧单页表单 + 顶部搜索；所有变更即时生效并持久化（无 Save/Cancel）。
 * 入口：工具栏齿轮 / Ctrl+, / 帮助菜单 / AI 面板齿轮（深链到 AI 分区）。
 *
 * 职责边界：
 * - 只负责 DOM 渲染、页面路由、搜索、键盘与控件绑定；
 * - 设置读写通过 deps 提供（app.js 的 state.settings / persistSettings / 各 apply* 函数）；
 * - AI Key 与网络只走 window.api.ai.*（与 ai-panel 相同的 IPC），本模块不接触明文存储；
 * - 自定义指令的清洗、导入导出复用 ai-commands.js 的纯函数。
 */

import { $, $$, el, clamp, copyText, normalizeFontSize } from './util.js'
import { icons } from './icons.js'
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTIONS,
  comboFromEvent,
  findShortcutConflict,
  resolveShortcutAction,
  resolveShortcuts,
  shortcutGroups,
  withShortcutOverride,
} from './shortcuts.js'
import { parseSettingsBackup, serializeSettingsBackup } from './settings-backup.js'
import {
  BUILTIN_COMMANDS,
  COMMAND_APPLIES,
  COMMAND_LABEL_MAX,
  COMMAND_PROMPT_MAX,
  COMMAND_SCOPES,
  MAX_CUSTOM_COMMANDS,
  mergeImported,
  parseCommandsImport,
  sanitizeCustomCommands,
  serializeCommands,
} from './ai-commands.js'
import {
  CONTEXT_WINDOW_IDS,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_REASONING_EFFORT,
  OUTPUT_TOKEN_PRESETS,
} from './ai-options.js'

const PAGE_META = {
  general: { title: '通用', subtitle: '外观与界面布局', nav: 'general' },
  editor: { title: '编辑', subtitle: '编辑行为、字号与文件', nav: 'editor' },
  preview: { title: '预览', subtitle: 'Markdown 渲染与阅读体验', nav: 'preview' },
  ai: { title: 'AI 助手', subtitle: 'DeepSeek 连接、生成参数与隐私', nav: 'ai' },
  'ai-commands': { title: 'AI 指令', subtitle: '内置指令与自定义指令管理', nav: 'ai', subpage: true, parent: 'ai' },
  shortcuts: { title: '快捷键', subtitle: '查看并自定义应用级快捷键', nav: 'shortcuts' },
  about: { title: '关于与数据', subtitle: '版本、开源信息与隐私', nav: 'about' },
}

const VIEW_MODES = ['edit', 'split', 'preview', 'live']
const CONTEXT_WINDOW_LABELS = {
  auto: '自动（1M）',
  '32k': '32K',
  '64k': '64K',
  '128k': '128K（推荐）',
  '256k': '256K',
  '512k': '512K',
  '1m': '1M',
}
const REASONING_LABELS = { none: '关闭', low: '低', high: '高', max: '最高' }
const COMMAND_SCOPE_LABELS = { selection: '选区', document: '当前文档', none: '不附带' }
const COMMAND_APPLY_LABELS = {
  replace: '替换选区',
  insert: '插入光标',
  append: '追加文末',
  document: '整篇替换',
  none: '仅回答',
}

const LINK_TARGETS = {
  repo: 'https://github.com/crispy-A/MoDex',
  releases: 'https://github.com/crispy-A/MoDex/releases',
  license: 'https://github.com/crispy-A/MoDex/blob/main/LICENSE',
  'third-party': 'https://github.com/crispy-A/MoDex/blob/main/THIRD-PARTY-NOTICES',
}

const FALLBACK_MODELS = [
  {
    id: 'deepseek-flash',
    label: 'DeepSeek Flash',
    description: '快速、通用',
    contextWindowTokens: 1048576,
    maxOutputTokens: 393216,
  },
  {
    id: 'deepseek-v4-pro',
    label: 'DeepSeek V4 Pro',
    description: '更强推理，支持工具 / 联网（后续开放）',
    contextWindowTokens: 1048576,
    maxOutputTokens: 393216,
  },
]

const FALLBACK_PREVIEW_STYLES = [
  { id: 'codex', label: 'Codex 极简' },
  { id: 'github', label: 'GitHub 文档风' },
  { id: 'vue', label: 'Vue 文档风' },
  { id: 'notion', label: 'Notion 极简风' },
  { id: 'feishu', label: '飞书云文档风' },
  { id: 'tailwind', label: 'Tailwind Typography' },
  { id: 'serif', label: '报刊衬线风' },
]

/**
 * 设置页打开时，Ctrl/Meta 组合是否应继续冒泡给 app.js 的全局快捷键处理（纯函数，可单测）。
 * - 默认 Ctrl+, 始终放行（app:settings 打开 / 关闭设置）；
 * - 用户把「打开设置」改到其它组合键时，也放行该组合（与 app.js 只放行 app:settings 动作一致）；
 * - Ctrl+F 由设置页自己的搜索分支优先处理；
 * - 其余组合在 capture 阶段只 stopPropagation、不 preventDefault，保留撤销 / 复制 / 粘贴等原生编辑行为。
 */
export function isSettingsShortcutPassthrough(event, shortcuts = {}) {
  if (comboFromEvent(event) === 'Ctrl+,') return true
  // 仅当该事件解析为 app:settings（用户可能改了它的组合键）时放行；其它自定义组合仍拦截
  return resolveShortcutAction(resolveShortcuts(shortcuts), event) === 'app:settings'
}

function formatTokenCount(value) {
  const tokens = Number(value) || 0
  if (!tokens) return '—'
  if (tokens >= 1024 * 1024) return `${Math.round((tokens / (1024 * 1024)) * 10) / 10}M`
  if (tokens >= 1024) return `${Math.round(tokens / 1024)}K`
  return String(tokens)
}

function formatSessionCount(count) {
  const value = Number(count)
  if (!Number.isFinite(value) || value < 0) return '—'
  return `${value} 个会话`
}

/**
 * 初始化设置页。
 * @param {{
 *   api: typeof window.api,
 *   toast: { show?: Function, error?: Function, success?: Function },
 *   getSettings: () => object,
 *   getAppVersion: () => string,
 *   getPreviewStyles?: () => Array<{ id: string, label: string }>,
 *   setThemePreference: (pref: 'system'|'light'|'dark') => void,
 *   setViewMode: (mode: 'edit'|'split'|'preview'|'live') => void,
 *   setSidebarVisible: (visible: boolean) => void,
 *   setSidebarWidth: (width: number) => void,
 *   setFontSize: (size: number) => void,
 *   setPreviewStyle: (style: string) => void,
 *   setEditorFont: (font: 'mono'|'system') => void,
 *   setTabSize: (size: 2|4) => void,
 *   setWordWrap: (enabled: boolean) => void,
 *   setPreviewSyncScroll: (enabled: boolean) => void,
 *   setPreviewWidth: (width: 'comfortable'|'wide'|'full') => void,
 *   setRestoreFoldersOnStartup: (enabled: boolean) => void,
 *   setStartupMode: (mode: 'welcome'|'last-file') => void,
 *   getPaths?: () => { userData?: string },
 *   getRecentSummary?: () => { files?: number, folders?: number },
 *   clearRecentAll?: () => Promise<void>,
 *   reveal?: (targetPath: string) => void,
 *   applyImportedSettings?: (patch: object, commands: object[] | null) => Promise<object>,
 *   persistSettings: (patch: object) => void,
 *   onAiSettingsChanged?: () => void,
 *   onAiKeyChanged?: () => void,
 *   onAiSessionsChanged?: () => void,
 *   saveAiCommands: (list: object[]) => Promise<object[]>,
 *   onBeforeOpen?: () => void,
 *   openExternal?: (url: string) => void,
 * }} deps
 */
export function initSettings(deps = {}) {
  const api = deps.api || (typeof window !== 'undefined' ? window.api : undefined)
  const aiApi = api?.ai || null
  const toast = deps.toast || {}
  const getSettings = () => deps.getSettings?.() || {}

  const root = $('#settings')
  if (!root) throw new Error('缺少 #settings 根元素')
  const panel = root.querySelector('.settings-panel')
  const scrim = root.querySelector('.settings-scrim')
  const searchInput = $('#settings-search-input')
  const searchResults = $('#settings-search-results')
  const scrollEl = $('#settings-scroll')
  const navItems = $$('#settings .settings-nav-item')
  const pages = $$('#settings .settings-page')
  const titleEl = $('#settings-title')
  const subtitleEl = $('#settings-subtitle')
  const backBtn = $('#settings-back')
  const closeBtn = $('#settings-close')
  const doneBtn = $('#settings-done')
  const saveStateEl = $('#settings-save-state')
  const navVersionEl = $('#settings-nav-version')

  let isOpen = false
  let currentPage = 'general'
  let lastTrigger = null
  let searchMatches = []
  let searchActiveIndex = -1
  let keyConfirmTimer = null
  let keyConfirming = false
  let sessionConfirmTimer = null
  let sessionConfirming = false
  let commandStatusTimer = null
  let editingCommandId = ''
  /** 正在录制快捷键的 action id（空 = 未录制） */
  let recordingShortcutId = ''
  let shortcutStatusTimer = null

  const aiState = {
    loaded: false,
    loading: false,
    hasKey: false,
    maskedKey: '',
    models: FALLBACK_MODELS.slice(),
    defaultModel: 'deepseek-flash',
    sessions: [],
    sessionsLoaded: false,
  }

  const aiBootstrapPromise = { current: null }

  // ---------------------------------------------------------------------------
  // 小工具
  // ---------------------------------------------------------------------------

  function showToast(message, type = 'info') {
    if (typeof toast.show === 'function') toast.show(message, type)
    else if (type === 'error' && typeof toast.error === 'function') toast.error(message)
    else if (type === 'success' && typeof toast.success === 'function') toast.success(message)
  }

  function currentPageMeta() {
    return PAGE_META[currentPage] || PAGE_META.general
  }

  function focusWithoutScroll(node) {
    if (!node || typeof node.focus !== 'function') return
    try {
      node.focus({ preventScroll: true })
    } catch {
      node.focus()
    }
  }

  /** 统一写入反馈：底栏「已自动保存」状态（失败时控件回滚由 refresh 负责） */
  function setSaveFeedback(state = 'idle') {
    if (!saveStateEl) return
    saveStateEl.dataset.state = state
    saveStateEl.lastChild.textContent =
      state === 'saving' ? '正在保存…' : '已自动保存 · 设置仅保存在本机'
  }

  // ---------------------------------------------------------------------------
  // 路由 / 打开关闭
  // ---------------------------------------------------------------------------

  function open(page = null, { trigger = null } = {}) {
    if (isOpen) {
      if (page) showPage(page)
      return
    }
    isOpen = true
    lastTrigger = trigger || document.activeElement
    deps.onBeforeOpen?.()
    root.hidden = false
    document.getElementById('app')?.setAttribute('data-settings-open', 'true')
    refreshAll()
    showPage(page && PAGE_META[page] ? page : currentPage, { focus: true })
    void refreshAiState({ force: true })
  }

  function close() {
    if (!isOpen) return
    isOpen = false
    root.hidden = true
    document.getElementById('app')?.removeAttribute('data-settings-open')
    exitSearch({ restore: false })
    resetKeyConfirm()
    resetSessionConfirm()
    if (lastTrigger && typeof lastTrigger.focus === 'function') {
      focusWithoutScroll(lastTrigger)
    }
    lastTrigger = null
  }

  function toggle() {
    if (isOpen) close()
    else open()
  }

  function showPage(page, { focus = false } = {}) {
    if (!PAGE_META[page]) return
    currentPage = page
    const meta = PAGE_META[page]
    exitSearch({ restore: false })
    for (const item of pages) {
      const active = item.dataset.settingsPage === page
      item.classList.toggle('is-active', active)
      item.hidden = !active
    }
    for (const item of navItems) {
      const active = item.dataset.settingsNav === meta.nav
      item.classList.toggle('is-active', active)
      item.setAttribute('aria-selected', active ? 'true' : 'false')
      item.tabIndex = active ? 0 : -1
    }
    if (titleEl) {
      titleEl.textContent = meta.title
      titleEl.tabIndex = -1
    }
    if (subtitleEl) subtitleEl.textContent = meta.subtitle
    if (backBtn) backBtn.hidden = !meta.subpage
    if (scrollEl) scrollEl.scrollTop = 0
    if (page === 'ai') void refreshAiState()
    if (page === 'ai-commands') {
      renderBuiltinCommands()
      renderCustomCommands()
      renderCommandForm()
    }
    if (page === 'about') refreshAbout()
    if (page === 'preview') renderPreviewStyles()
    if (focus) {
      const navItem = navItems.find((item) => item.dataset.settingsNav === meta.nav)
      focusWithoutScroll(navItem || titleEl)
    }
  }

  function back() {
    const meta = currentPageMeta()
    if (meta.subpage && meta.parent) {
      showPage(meta.parent, { focus: true })
      return true
    }
    return false
  }

  // ---------------------------------------------------------------------------
  // 搜索
  // ---------------------------------------------------------------------------

  function rowLabel(row) {
    const label = row.querySelector('.settings-row-label')
    return label ? label.textContent.trim() : ''
  }

  function rowMatches(row, keyword) {
    const haystack = `${row.textContent || ''} ${row.dataset.settingsKeywords || ''}`.toLowerCase()
    return keyword.split(/\s+/).filter(Boolean).every((word) => haystack.includes(word))
  }

  function renderSearchResults(keyword) {
    if (!searchResults) return
    const normalized = String(keyword || '').trim().toLowerCase()
    searchMatches = []
    searchActiveIndex = -1
    if (!normalized || !normalized.length) {
      exitSearch()
      return
    }
    const rows = $$('#settings .settings-row')
    const grouped = new Map()
    for (const row of rows) {
      if (!rowMatches(row, normalized)) continue
      const page = row.closest('[data-settings-page]')?.dataset.settingsPage || 'general'
      if (!PAGE_META[page]) continue
      const entry = { row, page, label: rowLabel(row) }
      searchMatches.push(entry)
      if (!grouped.has(page)) grouped.set(page, [])
      grouped.get(page).push(entry)
    }
    searchResults.replaceChildren()
    searchResults.hidden = false
    scrollEl?.classList.add('is-searching')
    if (!searchMatches.length) {
      searchResults.append(
        el('div', { className: 'settings-search-empty' }, [
          el('p', { text: `没有找到“${keyword}”` }),
          el('p', { className: 'settings-search-hint', text: '试试：字号 / 预览样式 / API Key / 侧栏' }),
        ])
      )
      return
    }
    for (const [page, entries] of grouped) {
      const group = el('div', { className: 'settings-search-group' })
      group.append(el('div', { className: 'settings-search-group-title', text: PAGE_META[page].title }))
      for (const entry of entries) {
        const index = searchMatches.indexOf(entry)
        const button = el('button', {
          type: 'button',
          className: 'settings-search-result',
          dataset: { searchIndex: String(index) },
        })
        button.append(
          el('span', { className: 'settings-search-label', text: entry.label }),
          el('span', {
            className: 'settings-search-path',
            text: `${PAGE_META[page].title} › ${rowLabel(entry.row)}`,
          })
        )
        button.addEventListener('click', () => activateSearchResult(index))
        group.append(button)
      }
      searchResults.append(group)
    }
    setSearchActive(0)
  }

  function setSearchActive(index) {
    if (!searchMatches.length) return
    searchActiveIndex = ((index % searchMatches.length) + searchMatches.length) % searchMatches.length
    for (const node of $$('#settings-search-results .settings-search-result')) {
      node.classList.toggle('is-active', Number(node.dataset.searchIndex) === searchActiveIndex)
    }
  }

  function activateSearchResult(index) {
    const entry = searchMatches[index]
    if (!entry) return
    const { page } = entry
    const keyword = ''
    searchInput.value = keyword
    exitSearch({ restore: false })
    showPage(page)
    const row = entry.row
    if (row) {
      row.classList.add('is-highlight')
      row.scrollIntoView({ block: 'center' })
      setTimeout(() => row.classList.remove('is-highlight'), 1200)
    }
    focusWithoutScroll(titleEl)
  }

  function exitSearch({ restore = true } = {}) {
    if (searchInput) searchInput.value = ''
    if (searchResults) {
      searchResults.hidden = true
      searchResults.replaceChildren()
    }
    scrollEl?.classList.remove('is-searching')
    searchMatches = []
    searchActiveIndex = -1
    if (restore) {
      for (const item of pages) {
        const active = item.dataset.settingsPage === currentPage
        item.hidden = !active
        item.classList.toggle('is-active', active)
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 通用 / 编辑 / 预览
  // ---------------------------------------------------------------------------

  function refreshGeneral() {
    const settings = getSettings()
    const themeWrap = $('#settings-theme')
    if (themeWrap) {
      for (const button of themeWrap.querySelectorAll('[data-theme-value]')) {
        const active = button.dataset.themeValue === settings.theme
        button.classList.toggle('is-active', active)
        button.setAttribute('aria-pressed', active ? 'true' : 'false')
      }
    }
    const viewWrap = $('#settings-view-mode')
    if (viewWrap) {
      for (const button of viewWrap.querySelectorAll('[data-view-mode]')) {
        const active = button.dataset.viewMode === settings.viewMode
        button.classList.toggle('is-active', active)
        button.setAttribute('aria-pressed', active ? 'true' : 'false')
      }
    }
    const sidebarSwitch = $('#settings-sidebar-visible')
    if (sidebarSwitch) {
      const checked = Boolean(settings.sidebarVisible)
      sidebarSwitch.classList.toggle('is-on', checked)
      sidebarSwitch.setAttribute('aria-checked', checked ? 'true' : 'false')
    }
    const sidebarWidth = $('#settings-sidebar-width')
    if (sidebarWidth && document.activeElement !== sidebarWidth) sidebarWidth.value = String(settings.sidebarWidth)

    const restoreSwitch = $('#settings-restore-folders')
    if (restoreSwitch) {
      const checked = Boolean(settings.restoreFoldersOnStartup)
      restoreSwitch.classList.toggle('is-on', checked)
      restoreSwitch.setAttribute('aria-checked', checked ? 'true' : 'false')
    }
    const startupMode = $('#settings-startup-mode')
    if (startupMode) startupMode.value = settings.startupMode === 'last-file' ? 'last-file' : 'welcome'
  }

  function refreshEditor() {
    const settings = getSettings()
    const fontSize = $('#settings-font-size')
    if (fontSize && document.activeElement !== fontSize) fontSize.value = String(settings.fontSize)

    const fontWrap = $('#settings-editor-font')
    if (fontWrap) {
      for (const button of fontWrap.querySelectorAll('[data-editor-font]')) {
        const active = button.dataset.editorFont === (settings.editorFont === 'system' ? 'system' : 'mono')
        button.classList.toggle('is-active', active)
        button.setAttribute('aria-pressed', active ? 'true' : 'false')
      }
    }
    const tabWrap = $('#settings-tab-size')
    if (tabWrap) {
      for (const button of tabWrap.querySelectorAll('[data-tab-size]')) {
        const active = Number(button.dataset.tabSize) === (Number(settings.tabSize) === 4 ? 4 : 2)
        button.classList.toggle('is-active', active)
        button.setAttribute('aria-pressed', active ? 'true' : 'false')
      }
    }
    const wordWrapSwitch = $('#settings-word-wrap')
    if (wordWrapSwitch) {
      const checked = settings.wordWrap !== false
      wordWrapSwitch.classList.toggle('is-on', checked)
      wordWrapSwitch.setAttribute('aria-checked', checked ? 'true' : 'false')
    }
  }

  function renderPreviewStyles() {
    const wrap = $('#settings-preview-styles')
    if (!wrap) return
    const settings = getSettings()
    const styles = (deps.getPreviewStyles?.() || FALLBACK_PREVIEW_STYLES).map((style) => ({
      id: style.id,
      label: String(style.label || style.id).replace(/^当前 · /, ''),
    }))
    wrap.replaceChildren()
    for (const style of styles) {
      const active = settings.previewStyle === style.id
      const button = el('button', {
        type: 'button',
        className: `settings-style-card${active ? ' is-active' : ''}`,
        dataset: { previewStyle: style.id },
        role: 'radio',
        'aria-checked': active ? 'true' : 'false',
      })
      const mini = el('span', { className: `settings-style-mini settings-style-mini-${style.id}` })
      mini.append(
        el('span', { className: 'settings-style-mini-h', text: '雨夜' }),
        el('span', { className: 'settings-style-line settings-style-line-90' }),
        el('span', { className: 'settings-style-line settings-style-line-60' }),
        el('span', { className: 'settings-style-code' })
      )
      const name = el('span', { className: 'settings-style-name' }, [document.createTextNode(style.label)])
      if (active) name.append(el('span', { className: 'settings-style-check', html: icons.check }))
      button.append(mini, name)
      button.addEventListener('click', () => {
        deps.setPreviewStyle?.(style.id)
        renderPreviewStyles()
        setSaveFeedback('saved')
      })
      wrap.append(button)
    }
  }

  function refreshPreview() {
    const settings = getSettings()
    const syncSwitch = $('#settings-preview-sync')
    if (syncSwitch) {
      const checked = settings.previewSyncScroll !== false
      syncSwitch.classList.toggle('is-on', checked)
      syncSwitch.setAttribute('aria-checked', checked ? 'true' : 'false')
    }
    const widthSelect = $('#settings-preview-width')
    if (widthSelect) {
      const value = ['comfortable', 'wide', 'full'].includes(settings.previewWidth) ? settings.previewWidth : 'comfortable'
      widthSelect.value = value
    }
  }

  // ---------------------------------------------------------------------------
  // AI 数据（Key / 模型 / 会话）
  // ---------------------------------------------------------------------------

  async function refreshAiState({ force = false } = {}) {
    if (!aiApi) {
      aiState.loaded = true
      aiState.hasKey = false
      renderAiKey()
      renderModelCards()
      renderSessionCount('AI 功能未就绪')
      return
    }
    if (aiState.loading) return aiBootstrapPromise.current
    if (aiState.loaded && !force) {
      renderAiKey()
      renderModelCards()
      renderSessionCount()
      return null
    }
    aiState.loading = true
    renderAiKey()
    const task = (async () => {
      try {
        const info = await aiApi.bootstrap()
        if (info && info.ok !== false) {
          aiState.hasKey = Boolean(info.hasKey)
          aiState.maskedKey = info.maskedKey || ''
          aiState.defaultModel = info.defaultModel || 'deepseek-flash'
          if (Array.isArray(info.models) && info.models.length) aiState.models = info.models.slice()
        }
        aiState.loaded = true
        const sessions = await aiApi.listSessions().catch(() => null)
        if (sessions && sessions.ok !== false) {
          aiState.sessions = Array.isArray(sessions.sessions) ? sessions.sessions.slice() : []
          aiState.sessionsLoaded = true
        }
      } catch (error) {
        console.warn('[MoDex] 读取 AI 配置失败', error)
      } finally {
        aiState.loading = false
        renderAiKey()
        renderModelCards()
        renderSessionCount()
        renderReasoning()
        renderContextWindow()
        renderMaxOutput()
        renderIncludeContext()
      }
    })()
    aiBootstrapPromise.current = task
    return task
  }

  function setKeyStatusText(message, state = 'info') {
    const node = $('#settings-key-status-text')
    if (!node) return
    node.textContent = message || ''
    node.hidden = !message
    node.dataset.state = state
  }

  function renderAiKey() {
    const masked = $('#settings-key-masked')
    const status = $('#settings-key-status')
    const edit = $('#settings-key-edit')
    const clear = $('#settings-key-clear')
    const test = $('#settings-key-test')
    const form = $('#settings-key-form')
    if (form) form.hidden = true
    if (masked) masked.textContent = '••••••••••••'
    if (status) {
      status.textContent = aiState.loading ? '读取中…' : aiState.hasKey ? '已配置' : '未配置'
      status.dataset.state = aiState.hasKey ? 'ok' : 'empty'
      status.classList.toggle('is-ok', aiState.hasKey)
    }
    if (edit) edit.textContent = aiState.hasKey ? '更换密钥' : '配置密钥'
    if (clear) clear.hidden = !aiState.hasKey
    if (test) test.disabled = !aiState.hasKey || aiState.loading
    resetKeyConfirm()
  }

  function openKeyForm() {
    const form = $('#settings-key-form')
    const input = $('#settings-key-input')
    if (!form) return
    form.hidden = false
    setKeyStatusText('')
    if (input) {
      input.value = ''
      focusWithoutScroll(input)
    }
  }

  function closeKeyForm() {
    const form = $('#settings-key-form')
    if (form) form.hidden = true
    const input = $('#settings-key-input')
    if (input) input.value = ''
    setKeyStatusText('')
  }

  function resetKeyConfirm() {
    keyConfirming = false
    if (keyConfirmTimer) {
      clearTimeout(keyConfirmTimer)
      keyConfirmTimer = null
    }
    const clear = $('#settings-key-clear')
    if (clear) clear.textContent = '清除密钥'
  }

  async function saveKey() {
    const input = $('#settings-key-input')
    const save = $('#settings-key-save')
    const raw = String(input?.value || '').trim()
    if (!aiApi) {
      setKeyStatusText('AI 功能未就绪', 'error')
      return
    }
    if (!raw) {
      setKeyStatusText('请先输入 API Key', 'error')
      return
    }
    if (save) {
      save.disabled = true
      save.textContent = '验证中…'
    }
    setKeyStatusText('')
    try {
      const result = await aiApi.setKey(raw)
      if (!result || result.ok === false) throw new Error(result?.error?.message || result?.error || '保存失败')
      aiState.hasKey = Boolean(result.hasKey ?? true)
      aiState.maskedKey = result.maskedKey || ''
      const test = await aiApi.testConnection()
      if (!test || test.ok === false) throw new Error(test?.error?.message || test?.error || '连接测试未通过')
      const latency = Number(test.latencyMs) || 0
      setKeyStatusText(latency ? `连接成功 · ${latency}ms` : '连接成功', 'success')
      renderAiKey()
      await refreshAiState({ force: true })
      deps.onAiKeyChanged?.()
      showToast('AI 已就绪', 'success')
    } catch (error) {
      setKeyStatusText(error?.message || '保存或验证失败', 'error')
    } finally {
      if (save) {
        save.disabled = false
        save.textContent = '保存并验证'
      }
    }
  }

  async function testKey() {
    if (!aiApi) return
    if (!aiState.hasKey) {
      setKeyStatusText('请先配置 API Key', 'error')
      return
    }
    setKeyStatusText('测试中…', 'info')
    const test = $('#settings-key-test')
    if (test) test.disabled = true
    try {
      const result = await aiApi.testConnection()
      if (!result || result.ok === false) throw new Error(result?.error?.message || result?.error || '连接失败')
      const latency = Number(result.latencyMs) || 0
      setKeyStatusText(latency ? `连接成功 · ${latency}ms` : '连接成功', 'success')
    } catch (error) {
      setKeyStatusText(error?.message || '连接失败', 'error')
    } finally {
      if (test) test.disabled = false
    }
  }

  async function clearKey() {
    if (!aiApi || !aiState.hasKey) return
    if (!keyConfirming) {
      keyConfirming = true
      const clear = $('#settings-key-clear')
      if (clear) clear.textContent = '再次点击确认'
      if (keyConfirmTimer) clearTimeout(keyConfirmTimer)
      keyConfirmTimer = setTimeout(() => resetKeyConfirm(), 3000)
      return
    }
    resetKeyConfirm()
    try {
      await aiApi.clearKey()
      aiState.hasKey = false
      aiState.maskedKey = ''
      renderAiKey()
      setKeyStatusText('已清除本机保存的 API Key', 'success')
      deps.onAiKeyChanged?.()
    } catch (error) {
      setKeyStatusText(`清除失败：${error?.message || error}`, 'error')
    }
  }

  function renderModelCards() {
    const wrap = $('#settings-model-cards')
    if (!wrap) return
    const settings = getSettings()
    const active = settings.aiModel || aiState.defaultModel
    wrap.replaceChildren()
    for (const model of aiState.models) {
      const isActive = model.id === active
      const button = el('button', {
        type: 'button',
        className: `settings-model-card${isActive ? ' is-active' : ''}`,
        dataset: { aiModel: model.id },
        role: 'radio',
        'aria-checked': isActive ? 'true' : 'false',
      })
      const top = el('span', { className: 'settings-model-top' })
      top.append(el('span', { className: 'settings-model-name', text: model.label || model.id }))
      if (isActive) top.append(el('span', { className: 'settings-style-check', html: icons.check }))
      const meta = []
      if (model.contextWindowTokens) meta.push(`${formatTokenCount(model.contextWindowTokens)} 上下文`)
      if (model.maxOutputTokens) meta.push(`${formatTokenCount(model.maxOutputTokens)} 输出`)
      button.append(
        top,
        el('span', { className: 'settings-model-desc', text: model.description || '' }),
        el('span', { className: 'settings-model-meta', text: meta.join(' · ') })
      )
      button.addEventListener('click', () => {
        if (settings.aiModel === model.id) return
        deps.persistSettings?.({ aiModel: model.id })
        deps.onAiSettingsChanged?.()
        renderModelCards()
        setSaveFeedback('saved')
      })
      wrap.append(button)
    }
  }

  function renderReasoning() {
    const wrap = $('#settings-reasoning')
    if (!wrap) return
    const value = getSettings().aiReasoningEffort || DEFAULT_REASONING_EFFORT
    for (const button of wrap.querySelectorAll('[data-reasoning-effort]')) {
      const active = button.dataset.reasoningEffort === value
      button.classList.toggle('is-active', active)
      button.setAttribute('aria-pressed', active ? 'true' : 'false')
    }
  }

  function renderContextWindow() {
    const select = $('#settings-context-window')
    if (!select) return
    const current = getSettings().aiContextWindow || DEFAULT_CONTEXT_WINDOW
    select.replaceChildren()
    for (const id of CONTEXT_WINDOW_IDS) {
      select.append(el('option', { value: id, text: CONTEXT_WINDOW_LABELS[id] || id }))
    }
    select.value = CONTEXT_WINDOW_IDS.includes(current) ? current : DEFAULT_CONTEXT_WINDOW
  }

  function outputPresetLabel(value) {
    const tokens = Number(value) || 0
    return tokens >= 1024 ? `${Math.round(tokens / 1024)}K` : String(tokens)
  }

  function renderMaxOutput() {
    const select = $('#settings-max-output')
    if (!select) return
    const current = Number(getSettings().aiMaxOutputTokens) || DEFAULT_MAX_OUTPUT_TOKENS
    const presets = [...OUTPUT_TOKEN_PRESETS]
    if (!presets.includes(current)) presets.push(current)
    presets.sort((a, b) => a - b)
    select.replaceChildren()
    for (const value of presets) {
      const label = outputPresetLabel(value)
      let suffix = ''
      if (value === 8192) suffix = '（推荐）'
      else if (value === OUTPUT_TOKEN_PRESETS[OUTPUT_TOKEN_PRESETS.length - 1]) suffix = '（上限）'
      select.append(el('option', { value: String(value), text: `${label}${suffix}` }))
    }
    select.value = String(current)
  }

  function renderIncludeContext() {
    const node = $('#settings-include-context')
    if (!node) return
    const checked = Boolean(getSettings().aiIncludeContext)
    node.classList.toggle('is-on', checked)
    node.setAttribute('aria-checked', checked ? 'true' : 'false')
  }

  function renderSessionCount(explicitText = '') {
    const node = $('#settings-session-count')
    if (!node) return
    if (explicitText) {
      node.textContent = explicitText
      return
    }
    node.textContent = aiState.sessionsLoaded ? formatSessionCount(aiState.sessions.length) : '读取中…'
  }

  function resetSessionConfirm() {
    sessionConfirming = false
    if (sessionConfirmTimer) {
      clearTimeout(sessionConfirmTimer)
      sessionConfirmTimer = null
    }
    const button = $('#settings-clear-sessions')
    if (button) button.textContent = '清除全部…'
  }

  async function clearSessions() {
    if (!aiApi) return
    if (!sessionConfirming) {
      sessionConfirming = true
      const button = $('#settings-clear-sessions')
      if (button) button.textContent = '再次点击确认'
      if (sessionConfirmTimer) clearTimeout(sessionConfirmTimer)
      sessionConfirmTimer = setTimeout(() => resetSessionConfirm(), 4000)
      return
    }
    resetSessionConfirm()
    const button = $('#settings-clear-sessions')
    if (button) button.disabled = true
    try {
      const result = await aiApi.listSessions()
      const sessions = result && result.ok !== false && Array.isArray(result.sessions) ? result.sessions : []
      for (const session of sessions) {
        if (session && session.id) await aiApi.deleteSession(session.id)
      }
      aiState.sessions = []
      aiState.sessionsLoaded = true
      renderSessionCount()
      deps.onAiSessionsChanged?.()
      showToast(`已清除 ${sessions.length} 个本地会话`, 'success')
    } catch (error) {
      showToast(`清除会话失败：${error?.message || error}`, 'error')
    } finally {
      if (button) button.disabled = false
    }
  }

  function renderCommandCount() {
    const node = $('#settings-commands-count')
    if (!node) return
    const custom = sanitizeCustomCommands(getSettings().aiCustomCommands)
    node.textContent = `${BUILTIN_COMMANDS.length} 条内置 · ${custom.length} 条自定义`
  }

  // ---------------------------------------------------------------------------
  // AI 指令子页
  // ---------------------------------------------------------------------------

  function renderBuiltinCommands() {
    const wrap = $('#settings-builtin-list')
    if (!wrap) return
    wrap.replaceChildren()
    for (const command of BUILTIN_COMMANDS) {
      const row = el('div', { className: 'settings-builtin-row', dataset: { builtinCommand: command.id } })
      row.append(
        el('span', { className: 'settings-builtin-label', text: command.label }),
        el('span', {
          className: 'settings-builtin-meta',
          text: `${COMMAND_SCOPE_LABELS[command.scope] || command.scope} · ${COMMAND_APPLY_LABELS[command.apply] || command.apply}`,
        })
      )
      wrap.append(row)
    }
  }

  function customCommands() {
    return sanitizeCustomCommands(getSettings().aiCustomCommands)
  }

  function setCommandStatus(message, state = 'info') {
    const node = $('#settings-cmd-status')
    if (!node) return
    node.textContent = message || ''
    node.hidden = !message
    node.dataset.state = state
    if (commandStatusTimer) clearTimeout(commandStatusTimer)
    if (message) commandStatusTimer = setTimeout(() => {
      node.hidden = true
    }, 5000)
  }

  function renderCustomCommands() {
    const wrap = $('#settings-custom-list')
    if (!wrap) return
    const list = customCommands()
    wrap.replaceChildren()
    const empty = $('#settings-custom-empty')
    if (empty) empty.hidden = list.length > 0
    for (const command of list) {
      const row = el('div', { className: 'settings-custom-row', dataset: { aiCustomCommand: command.id } })
      const main = el('div', { className: 'settings-custom-main' })
      main.append(
        el('span', { className: 'settings-custom-title', text: command.label }),
        el('span', {
          className: 'settings-custom-meta',
          text: `${COMMAND_SCOPE_LABELS[command.scope] || command.scope} · ${COMMAND_APPLY_LABELS[command.apply] || command.apply} · ${command.id}`,
        }),
        el('span', { className: 'settings-custom-prompt', text: command.prompt })
      )
      const actions = el('div', { className: 'settings-custom-actions' })
      const edit = el('button', { type: 'button', className: 'settings-btn', dataset: { cmdEdit: command.id }, text: '编辑' })
      const del = el('button', { type: 'button', className: 'settings-btn settings-btn-danger', dataset: { cmdDelete: command.id }, text: '删除' })
      edit.addEventListener('click', () => fillCommandForm(command))
      del.addEventListener('click', () => void deleteCommand(command))
      actions.append(edit, del)
      row.append(main, actions)
      wrap.append(row)
    }
    const limit = $('#settings-commands-limit')
    if (limit) limit.textContent = `${list.length} / ${MAX_CUSTOM_COMMANDS} 条`
    renderCommandCount()
  }

  function fillCommandForm(command = null) {
    editingCommandId = command?.id || ''
    const set = (selector, value) => {
      const node = $(selector)
      if (node) node.value = value
    }
    set('#settings-cmd-id', command?.id || '')
    set('#settings-cmd-label', command?.label || '')
    set('#settings-cmd-prompt', command?.prompt || '')
    set('#settings-cmd-scope', COMMAND_SCOPES.includes(command?.scope) ? command.scope : 'selection')
    set('#settings-cmd-apply', COMMAND_APPLIES.includes(command?.apply) ? command.apply : 'replace')
    const save = $('#settings-cmd-save')
    if (save) save.textContent = editingCommandId ? '保存修改' : '添加指令'
    const cancel = $('#settings-cmd-cancel')
    if (cancel) cancel.hidden = !editingCommandId
    setCommandStatus('')
    if (command) {
      setCommandStatus(`正在编辑「${command.label}」，修改后点「保存修改」`, 'info')
      focusWithoutScroll($('#settings-cmd-label'))
    }
  }

  function renderCommandForm() {
    renderCustomCommands()
    fillCommandForm(null)
  }

  function readCommandForm() {
    const label = $('#settings-cmd-label')?.value.trim() || ''
    const prompt = $('#settings-cmd-prompt')?.value.trim() || ''
    const scope = $('#settings-cmd-scope')?.value || 'none'
    const apply = $('#settings-cmd-apply')?.value || 'none'
    return { label, prompt, scope, apply }
  }

  function deriveCommandId(label, list) {
    let id = label
      .trim()
      .replace(/[^A-Za-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
    if (!id || /^[0-9-]+$/.test(id)) id = `cmd-${Date.now().toString(36)}`
    if (id.startsWith('builtin:')) id = `x-${id}`
    let unique = id
    let counter = 2
    while (list.some((item) => item.id === unique)) {
      unique = `${id}-${counter}`
      counter += 1
    }
    return unique.slice(0, 40)
  }

  async function saveCommand() {
    const form = readCommandForm()
    const label = form.label.slice(0, COMMAND_LABEL_MAX).trim()
    const prompt = form.prompt.slice(0, COMMAND_PROMPT_MAX).trim()
    if (!label) return setCommandStatus('名称不能为空', 'error')
    if (!prompt) return setCommandStatus('提示词不能为空', 'error')
    if (!COMMAND_SCOPES.includes(form.scope) || !COMMAND_APPLIES.includes(form.apply)) {
      return setCommandStatus('作用域或回答去向不合法', 'error')
    }
    const list = customCommands()
    if (editingCommandId) {
      const index = list.findIndex((item) => item.id === editingCommandId)
      if (index < 0) return setCommandStatus('要编辑的指令已不存在，请重新选择', 'error')
      list[index] = { ...list[index], label, prompt, scope: form.scope, apply: form.apply }
    } else {
      if (list.length >= MAX_CUSTOM_COMMANDS) return setCommandStatus(`自定义指令已达上限 ${MAX_CUSTOM_COMMANDS} 条`, 'error')
      list.push({ id: deriveCommandId(label, list), label, prompt, scope: form.scope, apply: form.apply })
    }
    try {
      await deps.saveAiCommands?.(list)
      renderCommandForm()
      renderCommandCount()
      setCommandStatus(editingCommandId ? `已保存「${label}」` : `已添加「${label}」`, 'success')
      showToast(editingCommandId ? '已保存指令' : '已添加指令', 'success')
    } catch (error) {
      setCommandStatus(`保存失败：${error?.message || error}`, 'error')
    }
  }

  async function deleteCommand(command) {
    const list = customCommands().filter((item) => item.id !== command.id)
    try {
      await deps.saveAiCommands?.(list)
      renderCommandForm()
      setCommandStatus(`已删除「${command.label}」`, 'success')
    } catch (error) {
      setCommandStatus(`删除失败：${error?.message || error}`, 'error')
    }
  }

  async function importCommands(text) {
    const result = parseCommandsImport(text)
    if (!result.ok) return setCommandStatus(`导入失败：${result.error}`, 'error')
    if (!result.commands.length) return setCommandStatus('导入内容里没有合法指令', 'error')
    try {
      await deps.saveAiCommands?.(mergeImported(customCommands(), result.commands))
      renderCommandForm()
      const note = result.skipped > 0 ? `，跳过 ${result.skipped} 条非法项` : ''
      setCommandStatus(`已导入 ${result.commands.length} 条指令${note}`, 'success')
      showToast('指令已导入', 'success')
    } catch (error) {
      setCommandStatus(`导入失败：${error?.message || error}`, 'error')
    }
  }

  async function exportCommands() {
    const ok = await copyText(serializeCommands(customCommands()))
    if (ok) {
      setCommandStatus(`已复制 ${customCommands().length} 条指令的 JSON`, 'success')
      showToast('指令 JSON 已复制到剪贴板', 'success')
    } else {
      setCommandStatus('复制失败', 'error')
    }
  }

  // ---------------------------------------------------------------------------
  // 关于
  // ---------------------------------------------------------------------------

  function refreshAbout() {
    const version = deps.getAppVersion?.() || '—'
    const versionEl = $('#settings-about-version')
    if (versionEl) versionEl.textContent = `${version} · 正式版`
    const env = api?.versions
    const envEl = $('#settings-about-env')
    if (envEl) {
      envEl.textContent = env
        ? `Electron ${env.electron || '—'} · Chromium ${env.chrome || '—'} · Node ${env.node || '—'}`
        : '—'
    }
    if (navVersionEl) navVersionEl.textContent = `MoDex ${version}`
    const paths = deps.getPaths?.() || {}
    const dataPath = $('#settings-userdata-path')
    if (dataPath) {
      dataPath.textContent = paths.userData || '不可用'
      dataPath.title = paths.userData || ''
    }
    const recent = deps.getRecentSummary?.() || {}
    const summary = $('#settings-recent-summary')
    if (summary) {
      summary.textContent = `${Number(recent.files) || 0} 个文件 · ${Number(recent.folders) || 0} 个文件夹`
    }
  }

  // ---------------------------------------------------------------------------
  // 开关 / 分段 / 步进器绑定
  // ---------------------------------------------------------------------------

  function bindSwitch(nodeId, readValue, applyValue) {
    const node = $(nodeId)
    if (!node) return
    let busy = false
    const toggle = async () => {
      if (busy) return
      busy = true
      try {
        await applyValue(!readValue())
        setSaveFeedback('saved')
      } finally {
        busy = false
      }
    }
    node.addEventListener('click', () => void toggle())
    node.addEventListener('keydown', (event) => {
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault()
        void toggle()
      }
    })
  }

  function bindSegment(containerSelector, dataKey, onPick) {
    const wrap = $(containerSelector)
    if (!wrap) return
    for (const button of wrap.querySelectorAll(`[data-${dataKey}]`)) {
      button.addEventListener('click', () => onPick(button.getAttribute(`data-${dataKey}`)))
    }
  }

  function bindStepper(field, inputSelector, range) {
    const [min, max] = range
    const read = () => Number($(inputSelector)?.value)
    const commit = (value) => {
      const next = Math.round(clamp(Number(value) || min, min, max))
      if (field === 'sidebarWidth') deps.setSidebarWidth?.(next)
      else deps.setFontSize?.(next)
      const input = $(inputSelector)
      if (input) input.value = String(field === 'fontSize' ? normalizeFontSize(next) : next)
      setSaveFeedback('saved')
    }
    for (const button of $$(`#settings [data-stepper="${field}"]`)) {
      button.addEventListener('click', () => {
        const delta = Number(button.dataset.stepperDelta) || 0
        commit(read() + delta)
      })
    }
    const input = $(inputSelector)
    if (!input) return
    input.addEventListener('change', () => commit(input.value))
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        commit(input.value)
        input.blur()
      }
    })
  }

  // ---------------------------------------------------------------------------
  // 快捷键自定义（P2）
  // ---------------------------------------------------------------------------

  function setShortcutStatus(message, state = 'info') {
    const node = $('#settings-shortcuts-status')
    if (!node) return
    node.textContent = message || ''
    node.hidden = !message
    node.dataset.state = state
    if (shortcutStatusTimer) clearTimeout(shortcutStatusTimer)
    if (message) {
      shortcutStatusTimer = setTimeout(() => {
        node.hidden = true
      }, 5000)
    }
  }

  function renderShortcuts() {
    const wrap = $('#settings-shortcut-groups')
    if (!wrap) return
    const settings = getSettings()
    const overrides = settings.shortcuts && typeof settings.shortcuts === 'object' ? settings.shortcuts : {}
    const groups = shortcutGroups(resolveShortcuts(overrides))
    wrap.replaceChildren()
    for (const group of groups) {
      const groupEl = el('div', { className: 'settings-shortcut-group' })
      groupEl.append(el('div', { className: 'settings-shortcut-group-title', text: group.group }))
      for (const row of group.rows) {
        const rowEl = el('div', {
          className: `settings-shortcut-row${recordingShortcutId === row.id ? ' is-recording' : ''}`,
          dataset: { shortcutId: row.id },
        })
        const label = el('span', { className: 'settings-shortcut-label', text: row.label })
        const combo = el('span', { className: 'settings-shortcut-combo' })
        combo.append(
          el('kbd', { text: row.combo || '未设置' })
        )
        const actions = el('span', { className: 'settings-shortcut-actions' })
        const record = el('button', {
          type: 'button',
          className: 'settings-btn settings-shortcut-record',
          text: recordingShortcutId === row.id ? '按下组合键…' : '录制',
          dataset: { shortcutRecord: row.id },
        })
        record.addEventListener('click', () => {
          if (recordingShortcutId === row.id) {
            cancelShortcutRecording()
            return
          }
          recordingShortcutId = row.id
          renderShortcuts()
          setShortcutStatus(`按下新的组合键：${row.label}（Esc 取消）`, 'info')
        })
        actions.append(record)
        if (overrides[row.id] && Object.prototype.hasOwnProperty.call(overrides, row.id)) {
          const reset = el('button', {
            type: 'button',
            className: 'settings-link',
            text: '恢复默认',
            dataset: { shortcutReset: row.id },
          })
          reset.addEventListener('click', () => resetShortcut(row.id))
          actions.append(reset)
        }
        rowEl.append(label, combo, actions)
        groupEl.append(rowEl)
      }
      wrap.append(groupEl)
    }
  }

  function cancelShortcutRecording() {
    recordingShortcutId = ''
    renderShortcuts()
    setShortcutStatus('已取消录制', 'info')
  }

  /** 录制态键盘处理：返回 true 表示已消费 */
  function handleShortcutKey(event) {
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') {
      cancelShortcutRecording()
      return true
    }
    const actionId = recordingShortcutId
    if (!actionId) return true
    const combo = comboFromEvent(event)
    if (!combo) {
      setShortcutStatus('组合键需包含 Ctrl 或 Alt，且不能只按修饰键', 'error')
      return true
    }
    const conflict = findShortcutConflict(getSettings().shortcuts, actionId, combo)
    if (conflict) {
      setShortcutStatus(`无法使用 ${combo}：与「${conflict.label}」冲突`, 'error')
      return true
    }
    const next = withShortcutOverride(getSettings().shortcuts, actionId, combo)
    deps.persistSettings?.({ shortcuts: next })
    recordingShortcutId = ''
    renderShortcuts()
    const action = SHORTCUT_ACTIONS.find((item) => item.id === actionId)
    setShortcutStatus(`已把「${action ? action.label : actionId}」设为 ${combo}`, 'success')
    return true
  }

  function resetShortcut(actionId) {
    const next = withShortcutOverride(getSettings().shortcuts, actionId, DEFAULT_SHORTCUTS[actionId])
    deps.persistSettings?.({ shortcuts: next })
    recordingShortcutId = ''
    renderShortcuts()
    setShortcutStatus('已恢复该快捷键默认值', 'success')
  }

  function resetAllShortcuts() {
    deps.persistSettings?.({ shortcuts: {} })
    recordingShortcutId = ''
    renderShortcuts()
    setShortcutStatus('已恢复全部快捷键默认值', 'success')
  }

  // ---------------------------------------------------------------------------
  // 设置备份（P2：导出 / 导入 JSON）
  // ---------------------------------------------------------------------------

  function setBackupStatus(message, state = 'info') {
    const node = $('#settings-backup-status')
    if (!node) return
    node.textContent = message || '—'
    node.dataset.state = state
  }

  async function exportSettingsBackup() {
    const text = serializeSettingsBackup(getSettings(), getSettings().aiCustomCommands)
    const ok = await copyText(text)
    setBackupStatus(ok ? `已复制设置 JSON（${text.length} 字符）` : '复制失败，请重试', ok ? 'success' : 'error')
    showToast(ok ? '设置已复制为 JSON' : '复制设置失败', ok ? 'success' : 'error')
  }

  async function importSettingsBackup(text) {
    const parsed = parseSettingsBackup(text)
    if (!parsed.ok) {
      setBackupStatus(`导入失败：${parsed.error}`, 'error')
      return
    }
    try {
      await deps.applyImportedSettings?.(parsed.patch, parsed.commands)
      refreshAll()
      // commands 为 null：备份未包含 aiCustomCommands（如裸 settings 对象），保留现有自定义指令
      const commandCount = Array.isArray(parsed.commands) ? parsed.commands.length : null
      const commandNote =
        commandCount === null
          ? '（备份未包含自定义指令，已保留现有指令）'
          : commandCount > 0
            ? `，并导入 ${commandCount} 条自定义指令`
            : '，已清空自定义指令'
      setBackupStatus(`已导入设置${commandNote}`, 'success')
      showToast('设置已导入', 'success')
    } catch (error) {
      setBackupStatus(`导入失败：${error?.message || error}`, 'error')
    }
  }

  function bindStaticEvents() {
    // 导航
    for (const item of navItems) {
      item.addEventListener('click', () => showPage(item.dataset.settingsNav, { focus: true }))
    }
    const navList = $('#settings .settings-nav-list')
    navList?.addEventListener('keydown', (event) => {
      const order = navItems.map((item) => item.dataset.settingsNav)
      const index = order.indexOf(currentPageMeta().nav)
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const delta = event.key === 'ArrowDown' ? 1 : -1
        const next = order[(index + delta + order.length) % order.length]
        showPage(next, { focus: true })
        return
      }
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        showPage(event.key === 'Home' ? order[0] : order[order.length - 1], { focus: true })
      }
    })

    backBtn?.addEventListener('click', () => back())
    closeBtn?.addEventListener('click', () => close())
    doneBtn?.addEventListener('click', () => close())
    scrim?.addEventListener('click', () => close())

    // 搜索（IME 组合输入期间不触发过滤，避免中文输入抖动）
    let composing = false
    searchInput?.addEventListener('compositionstart', () => {
      composing = true
    })
    searchInput?.addEventListener('compositionend', () => {
      composing = false
      const keyword = searchInput.value
      if (!keyword.trim()) exitSearch()
      else renderSearchResults(keyword)
    })
    searchInput?.addEventListener('input', () => {
      if (composing) return
      const keyword = searchInput.value
      if (!keyword.trim()) exitSearch()
      else renderSearchResults(keyword)
    })
    searchInput?.addEventListener('keydown', (event) => {
      if (!searchMatches.length) {
        if (event.key === 'Escape') {
          event.preventDefault()
          close()
        }
        return
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setSearchActive(searchActiveIndex + 1)
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setSearchActive(searchActiveIndex - 1)
      } else if (event.key === 'Enter') {
        event.preventDefault()
        activateSearchResult(searchActiveIndex)
      } else if (event.key === 'Escape') {
        event.preventDefault()
        searchInput.value = ''
        exitSearch({ restore: true })
      }
    })

    // 通用
    bindSegment('#settings-theme', 'theme-value', (value) => {
      deps.setThemePreference?.(value)
      refreshGeneral()
      setSaveFeedback('saved')
    })
    bindSegment('#settings-view-mode', 'view-mode', (value) => {
      if (!VIEW_MODES.includes(value)) return
      deps.setViewMode?.(value)
      refreshGeneral()
      setSaveFeedback('saved')
    })
    bindSwitch('#settings-sidebar-visible', () => Boolean(getSettings().sidebarVisible), (next) => {
      deps.setSidebarVisible?.(next)
      refreshGeneral()
    })
    bindStepper('sidebarWidth', '#settings-sidebar-width', [180, 520])

    // 编辑
    bindStepper('fontSize', '#settings-font-size', [12, 24])

    // 预览样式卡片在 renderPreviewStyles 内绑定

    // P1：启动 / 编辑器 / 预览
    bindSwitch('#settings-restore-folders', () => Boolean(getSettings().restoreFoldersOnStartup), (next) => {
      deps.setRestoreFoldersOnStartup?.(next)
      refreshGeneral()
    })
    $('#settings-startup-mode')?.addEventListener('change', (event) => {
      deps.setStartupMode?.(event.target.value)
      refreshGeneral()
      setSaveFeedback('saved')
    })
    bindSegment('#settings-editor-font', 'editor-font', (value) => {
      deps.setEditorFont?.(value)
      refreshEditor()
      setSaveFeedback('saved')
    })
    bindSegment('#settings-tab-size', 'tab-size', (value) => {
      deps.setTabSize?.(Number(value))
      refreshEditor()
      setSaveFeedback('saved')
    })
    bindSwitch('#settings-word-wrap', () => getSettings().wordWrap !== false, (next) => {
      deps.setWordWrap?.(next)
      refreshEditor()
    })
    bindSwitch('#settings-preview-sync', () => getSettings().previewSyncScroll !== false, (next) => {
      deps.setPreviewSyncScroll?.(next)
      refreshPreview()
    })
    $('#settings-preview-width')?.addEventListener('change', (event) => {
      deps.setPreviewWidth?.(event.target.value)
      refreshPreview()
      setSaveFeedback('saved')
    })

    // 快捷键自定义
    $('#settings-shortcuts-reset-all')?.addEventListener('click', () => resetAllShortcuts())

    // 关于：本机数据 / 设置备份
    $('#settings-open-userdata')?.addEventListener('click', () => {
      const userData = deps.getPaths?.()?.userData
      if (userData) deps.reveal?.(userData)
    })
    $('#settings-clear-recent')?.addEventListener('click', async () => {
      try {
        await deps.clearRecentAll?.()
        refreshAbout()
        showToast('已清空最近打开记录', 'success')
      } catch (error) {
        showToast(`清空记录失败：${error?.message || error}`, 'error')
      }
    })
    $('#settings-export-backup')?.addEventListener('click', () => void exportSettingsBackup())
    $('#settings-import-backup')?.addEventListener('click', () => {
      const input = $('#settings-import-file')
      if (input && typeof input.showPicker === 'function') {
        try {
          input.showPicker()
          return
        } catch {
          /* 退回 click() */
        }
      }
      input?.click()
    })
    $('#settings-import-file')?.addEventListener('change', async (event) => {
      const input = event.target
      const file = input.files?.[0]
      if (!file) return
      try {
        await importSettingsBackup(await file.text())
      } catch (error) {
        setBackupStatus(`读取文件失败：${error?.message || error}`, 'error')
      } finally {
        input.value = ''
      }
    })
    $('#settings-import-paste')?.addEventListener('click', async () => {
      try {
        await importSettingsBackup(await navigator.clipboard.readText())
      } catch {
        setBackupStatus('无法读取剪贴板，请用「导入文件」', 'error')
      }
    })

    // 恢复默认
    for (const button of $$('#settings [data-settings-reset]')) {
      button.addEventListener('click', () => resetPage(button.dataset.settingsReset))
    }

    // AI Key
    $('#settings-key-edit')?.addEventListener('click', () => openKeyForm())
    $('#settings-key-save')?.addEventListener('click', () => void saveKey())
    $('#settings-key-cancel')?.addEventListener('click', () => closeKeyForm())
    $('#settings-key-test')?.addEventListener('click', () => void testKey())
    $('#settings-key-clear')?.addEventListener('click', () => void clearKey())
    $('#settings-key-input')?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        void saveKey()
      }
    })

    // AI 参数
    bindSegment('#settings-reasoning', 'reasoning-effort', (value) => {
      if (!Object.prototype.hasOwnProperty.call(REASONING_LABELS, value)) return
      deps.persistSettings?.({ aiReasoningEffort: value })
      deps.onAiSettingsChanged?.()
      renderReasoning()
      setSaveFeedback('saved')
    })
    $('#settings-context-window')?.addEventListener('change', (event) => {
      const value = CONTEXT_WINDOW_IDS.includes(event.target.value) ? event.target.value : DEFAULT_CONTEXT_WINDOW
      deps.persistSettings?.({ aiContextWindow: value })
      renderContextWindow()
      setSaveFeedback('saved')
    })
    $('#settings-max-output')?.addEventListener('change', (event) => {
      const value = Number(event.target.value) || DEFAULT_MAX_OUTPUT_TOKENS
      deps.persistSettings?.({ aiMaxOutputTokens: value })
      renderMaxOutput()
      setSaveFeedback('saved')
    })
    bindSwitch('#settings-include-context', () => Boolean(getSettings().aiIncludeContext), (next) => {
      deps.persistSettings?.({ aiIncludeContext: next })
      deps.onAiSettingsChanged?.()
      renderIncludeContext()
    })

    // 指令 / 会话入口
    $('#settings-commands-manage')?.addEventListener('click', () => showPage('ai-commands', { focus: true }))
    $('#settings-clear-sessions')?.addEventListener('click', () => void clearSessions())

    // 指令子页
    $('#settings-cmd-save')?.addEventListener('click', () => void saveCommand())
    $('#settings-cmd-cancel')?.addEventListener('click', () => renderCommandForm())
    $('#settings-cmd-new')?.addEventListener('click', () => {
      renderCustomCommands()
      fillCommandForm(null)
    })
    $('#settings-cmd-export')?.addEventListener('click', () => void exportCommands())
    $('#settings-cmd-import')?.addEventListener('click', () => {
      const input = $('#settings-cmd-import-file')
      if (input && typeof input.showPicker === 'function') {
        try {
          input.showPicker()
          return
        } catch {
          /* 退回 click() */
        }
      }
      input?.click()
    })
    $('#settings-cmd-import-file')?.addEventListener('change', async (event) => {
      const input = event.target
      const file = input.files?.[0]
      if (!file) return
      try {
        await importCommands(await file.text())
      } catch (error) {
        setCommandStatus(`读取文件失败：${error?.message || error}`, 'error')
      } finally {
        input.value = ''
      }
    })
    $('#settings-cmd-import-paste')?.addEventListener('click', async () => {
      try {
        await importCommands(await navigator.clipboard.readText())
      } catch {
        setCommandStatus('无法读取剪贴板，请用「导入文件」', 'error')
      }
    })

    // 关于链接
    for (const button of $$('#settings [data-settings-link]')) {
      button.addEventListener('click', () => {
        const url = LINK_TARGETS[button.dataset.settingsLink]
        if (url) deps.openExternal?.(url)
      })
    }
  }

  function resetPage(page) {
    if (page === 'general') {
      deps.setThemePreference?.('system')
      deps.setViewMode?.('split')
      deps.setSidebarVisible?.(true)
      deps.setSidebarWidth?.(260)
      deps.setRestoreFoldersOnStartup?.(true)
      deps.setStartupMode?.('welcome')
      refreshGeneral()
    } else if (page === 'editor') {
      deps.setFontSize?.(15)
      deps.setEditorFont?.('mono')
      deps.setTabSize?.(2)
      deps.setWordWrap?.(true)
      refreshEditor()
    } else if (page === 'preview') {
      deps.setPreviewStyle?.('codex')
      deps.setPreviewSyncScroll?.(true)
      deps.setPreviewWidth?.('comfortable')
      renderPreviewStyles()
      refreshPreview()
    } else if (page === 'ai') {
      deps.persistSettings?.({
        aiModel: 'deepseek-flash',
        aiReasoningEffort: DEFAULT_REASONING_EFFORT,
        aiContextWindow: DEFAULT_CONTEXT_WINDOW,
        aiMaxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
        aiIncludeContext: false,
      })
      deps.onAiSettingsChanged?.()
      renderModelCards()
      renderReasoning()
      renderContextWindow()
      renderMaxOutput()
      renderIncludeContext()
    } else {
      return
    }
    setSaveFeedback('saved')
    showToast('已恢复本页默认值', 'success')
  }

  // ---------------------------------------------------------------------------
  // 键盘 / 焦点
  // ---------------------------------------------------------------------------

  function focusables() {
    if (!panel) return []
    return [...panel.querySelectorAll('button, input, select, textarea, [tabindex]')].filter((node) => {
      if (node.disabled) return false
      if (node.tabIndex < 0) return false
      return node.getClientRects().length > 0
    })
  }

  function onKeydownCapture(event) {
    if (!isOpen) return
    if (recordingShortcutId) {
      handleShortcutKey(event)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (searchMatches.length) {
        if (searchInput) searchInput.value = ''
        exitSearch({ restore: true })
        focusWithoutScroll(searchInput)
        return
      }
      if (back()) return
      close()
      return
    }
    const mod = event.ctrlKey || event.metaKey
    if (event.key === 'Tab') {
      const nodes = focusables()
      if (!nodes.length) {
        if (mod) event.stopPropagation()
        return
      }
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
      if (mod) event.stopPropagation()
      return
    }
    if (!mod) return
    const key = String(event.key || '').toLowerCase()
    if (!event.shiftKey && !event.altKey && (key === 'f' || event.code === 'KeyF')) {
      event.preventDefault()
      event.stopPropagation()
      focusWithoutScroll(searchInput)
      searchInput?.select()
      return
    }
    // 除 Ctrl+,（以及用户改绑后的 app:settings 组合）外，设置页打开时的所有 Ctrl/Meta 组合都不再
    // 冒泡到 window：即使用户把动作改到默认集合之外的组合键（如 Ctrl+Shift+G），也不会误触后台动作；
    // 只 stopPropagation、不 preventDefault，撤销 / 复制 / 粘贴等默认编辑行为仍作用于当前控件。
    // 录制态与 Esc / Tab 已在上方单独处理，不受影响。
    if (!isSettingsShortcutPassthrough(event, getSettings().shortcuts)) event.stopPropagation()
  }

  // ---------------------------------------------------------------------------
  // 刷新
  // ---------------------------------------------------------------------------

  function refreshAll() {
    refreshGeneral()
    refreshEditor()
    renderPreviewStyles()
    refreshPreview()
    renderShortcuts()
    renderReasoning()
    renderContextWindow()
    renderMaxOutput()
    renderIncludeContext()
    renderCommandCount()
    renderSessionCount()
    refreshAbout()
  }

  bindStaticEvents()
  // 用 window capture 监听：即使 AI 审阅态等更早注册的 document 捕获监听先执行，
  // 设置页的 Esc / Ctrl+F 也能优先处理，避免一次按键触发两层浮层。
  window.addEventListener('keydown', onKeydownCapture, true)
  refreshAll()

  return {
    open,
    close,
    toggle,
    isOpen: () => isOpen,
    getPage: () => currentPage,
    /** 供 app.js 在外部改动设置后同步控件（如快捷键切换主题） */
    refresh: () => {
      if (isOpen) refreshAll()
    },
  }
}
