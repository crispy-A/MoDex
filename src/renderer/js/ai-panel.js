/**
 * MoDex · AI 写作助手面板（渲染层 v1）
 *
 * 职责：面板三态（closed / open / rail）、模型菜单、历史会话、流式消息渲染、
 * 快捷提问、上下文开关、设置弹窗（API Key / 模型 / 连接测试）、
 * AI 指令（内置 + 自定义、/ 命令菜单、指令管理）、回答写回文档（插入 / 追加 / 替换选区）。
 *
 * 安全边界：本模块绝不接触 API Key 明文；所有网络与密钥存储都在主进程，
 * 通过 window.api.ai.* 的 IPC 白名单交互（preload 由主进程侧提供）。
 * 写回文档只通过 deps.applyAiResult（app.js 校验选区并走 editor 的撤销栈）。
 */

import { $, el, clamp, copyText, makeDragResizer, streamRenderInterval } from './util.js'
import { icons } from './icons.js'
import { renderMarkdown } from './markdown.js'
import { buildSessionSnapshot } from './session-snapshot.js'
import { createAiApply } from './ai-apply.js'
import {
  BUILTIN_COMMANDS,
  COMMAND_APPLIES,
  COMMAND_LABEL_MAX,
  COMMAND_PROMPT_MAX,
  COMMAND_SCOPES,
  MAX_CUSTOM_COMMANDS,
  buildCommandPrompt,
  commandAvailability,
  findCommand,
  mergeCommands,
  mergeImported,
  parseCommandsImport,
  sanitizeCustomCommands,
  serializeCommands,
} from './ai-commands.js'
import {
  CONTEXT_WINDOW_IDS as CONTEXT_WINDOW_OPTIONS,
  OUTPUT_TOKEN_PRESETS as MAX_OUTPUT_TOKEN_OPTIONS,
  REASONING_EFFORTS as REASONING_EFFORT_OPTIONS,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_REASONING_EFFORT,
  MIN_OUTPUT_TOKENS,
  MAX_OUTPUT_TOKENS,
} from './ai-options.js'

const FALLBACK_MODELS = [
  {
    id: 'deepseek-flash',
    label: 'DeepSeek Flash',
    description: '快速、通用',
    capabilities: ['reasoning', 'vision'],
  },
  {
    id: 'deepseek-v4-pro',
    label: 'DeepSeek V4 Pro',
    description: '更强推理，支持工具 / 联网（后续开放）',
    capabilities: ['reasoning', 'tools', 'web_search'],
  },
]
const DEFAULT_MODEL = 'deepseek-flash'
const HINT_NORMAL = 'Enter 发送 · Shift+Enter 换行'
const HINT_GENERATING = '生成中 · 可随时停止'
const PANEL_MODES = ['closed', 'open', 'rail']
const OVERLAY_MAX_WIDTH = 1180
const MIN_PANEL_WIDTH = 320
const MAX_PANEL_WIDTH = 560
const DEFAULT_PANEL_WIDTH = 360
const TITLE_LIMIT = 24
/**
 * 历史弹层的触发点：面板头部的历史按钮 + 侧条（rail）的历史按钮。
 * 「点击外部关闭」必须把两者都算作内部，否则侧条按钮会先展开面板再被自身点击关掉。
 */
const HISTORY_TRIGGER_SELECTOR = '#ai-history, #ai-rail-history, #ai-history-popover'

let MODULE_ID = 0

function genId(prefix) {
  MODULE_ID += 1
  const random = Math.random().toString(36).slice(2, 8)
  return `${prefix}_${Date.now().toString(36)}_${MODULE_ID.toString(36)}${random}`
}

function formatTime(timestamp) {
  const date = new Date(Number(timestamp) || Date.now())
  try {
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  } catch {
    return ''
  }
}

function formatRelative(timestamp) {
  const time = Number(timestamp)
  if (!Number.isFinite(time) || time <= 0) return ''
  const diff = Date.now() - time
  if (diff < 60 * 1000) return '刚刚'
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`
  const date = new Date(time)
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (time >= startOfToday) return `今天 ${formatTime(time)}`
  if (time >= startOfToday - 24 * 60 * 60 * 1000) return '昨天'
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

function formatDuration(ms) {
  const value = Number(ms)
  if (!Number.isFinite(value) || value <= 0) return ''
  if (value < 1000) return `${Math.round(value)}ms`
  if (value < 60000) return `${(value / 1000).toFixed(value < 10000 ? 1 : 0)}s`
  return `${Math.round(value / 60000)}m`
}

/** 最大输出 token：取整并夹到契约范围，非数字回落默认值 8192 */
function clampOutputTokens(value) {
  const tokens = Math.round(Number(value))
  if (!Number.isFinite(tokens)) return DEFAULT_MAX_OUTPUT_TOKENS
  return clamp(tokens, MIN_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS)
}

/** 把数值映射到 select 的既有档位：回落到不超过该值的最大档位（低于最小档位时取最小档位） */
function snapOutputTokens(value) {
  const tokens = clampOutputTokens(value)
  const matched = MAX_OUTPUT_TOKEN_OPTIONS.filter((option) => option <= tokens)
  return matched.length ? matched[matched.length - 1] : MAX_OUTPUT_TOKEN_OPTIONS[0]
}

function humanError(error) {
  if (!error) return { code: 'UNKNOWN', message: '请求失败，请重试', retryable: true }
  if (typeof error === 'string') return { code: 'UNKNOWN', message: error, retryable: true }
  return {
    code: error.code || 'UNKNOWN',
    message: error.message || '请求失败，请重试',
    retryable: error.retryable !== false,
    status: error.status,
  }
}

/**
 * 初始化 AI 面板。
 * deps: {
 *   api, toast, persistSettings, getSettings,
 *   getDocumentContext: () => ({ fileName, content, selectionText, wordCount }),
 *   applyAiResult?: (mode: 'insert'|'append'|'replace', text, target?) => { ok, reason? }
 * }
 */
export function initAiPanel(deps = {}) {
  const getSettings = () =>
    deps.getSettings?.() || {
      aiPanelMode: 'closed',
      aiPanelWidth: DEFAULT_PANEL_WIDTH,
      aiModel: DEFAULT_MODEL,
      aiIncludeContext: false,
      aiContextWindow: DEFAULT_CONTEXT_WINDOW,
      aiMaxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
      aiReasoningEffort: DEFAULT_REASONING_EFFORT,
      aiCustomCommands: [],
    }
  const aiApi = deps.api?.ai || null
  const toast = deps.toast || {}
  // 写回 / diff 预览统一走 ai-apply 模块；applyAiResult 由 app.js 提供校验与撤销栈
  const aiApply = createAiApply({
    applyAiResult: deps.applyAiResult,
    toast,
    getDocumentContent: () => String(docContext().content || ''),
    undo: deps.undoEditor,
  })

  const appEl = $('#app')
  const panel = $('#ai-panel')
  const resizer = $('#ai-resizer')
  const toggleBtn = $('#ai-toggle')
  const messagesEl = $('#ai-messages')
  const welcomeEl = $('#ai-welcome')
  const composer = $('#ai-composer')
  const sendBtn = $('#ai-send')
  const stopBtn = $('#ai-stop')
  const hintEl = $('#ai-hint')
  const modelButton = $('#ai-model-button')
  const modelLabel = $('#ai-model-label')
  const modelMenu = $('#ai-model-menu')
  const historyBtn = $('#ai-history')
  const historyPopover = $('#ai-history-popover')
  const contextToggle = $('#ai-context-toggle')
  const contextLabel = $('#ai-context-label')
  const contextMeta = $('#ai-context-meta')
  const settingsOverlay = $('#ai-settings')
  const keyInput = $('#ai-key-input')
  const keySave = $('#ai-key-save')
  const keyClear = $('#ai-key-clear')
  const modelSelect = $('#ai-model-select')
  const contextWindowSelect = $('#ai-context-window')
  const maxOutputSelect = $('#ai-max-output')
  const reasoningEffortSelect = $('#ai-reasoning-effort')
  const testConnectionBtn = $('#ai-test-connection')
  const connectionStatusEl = $('#ai-connection-status')
  const settingsStatusEl = $('#ai-settings-status')
  const settingsClose = $('#ai-settings-close')
  const sessionMini = $('#ai-session-list-mini')
  const welcomeStatus = $('#ai-welcome-status')
  const railMark = $('.ai-rail-mark')
  // 指令相关 DOM
  const commandListEl = $('#ai-command-list')
  const commandMenuEl = $('#ai-command-menu')
  const commandsOpenBtn = $('#ai-commands-open')
  const commandsOverlay = $('#ai-commands')
  const commandsBody = $('#ai-commands-body')
  const commandsClose = $('#ai-commands-close')

  let aiAvailable = Boolean(aiApi)
  let models = FALLBACK_MODELS.slice()
  let hasKey = false
  let maskedKey = ''
  let providerName = 'DeepSeek'
  let defaultModelId = DEFAULT_MODEL
  let mode = 'closed'
  let viewportObserver = null
  let panelWidth = DEFAULT_PANEL_WIDTH
  let currentSession = null
  let activeRequest = null
  let lastFailedRequest = null
  let sessions = []
  let unsubscribeEvent = null
  let modelMenuOpen = false
  let historyOpen = false
  let clearConfirmTimer = null
  let clearConfirming = false
  let pendingNewChat = false
  let pendingRestoreId = null
  let lastUsageText = ''
  let dragStartWidth = DEFAULT_PANEL_WIDTH
  let destroyed = false
  // 指令状态：commands = 自定义（settings）+ 内置；commandMenuOpen 为输入框「/」菜单
  let commands = mergeCommands([])
  let commandMenuOpen = false
  let commandMenuTimer = null

  // -------------------------------------------------------------------------
  // 小工具
  // -------------------------------------------------------------------------

  function currentSettings() {
    return getSettings()
  }

  function currentModel() {
    const value = currentSettings().aiModel
    return models.some((model) => model.id === value) ? value : defaultModelId
  }

  function findModel(modelId) {
    return models.find((model) => model.id === modelId) || models[0] || FALLBACK_MODELS[0]
  }

  function showToast(message, type = 'info') {
    if (typeof toast.show === 'function') toast.show(message, type)
    else if (type === 'error' && typeof toast.error === 'function') toast.error(message)
    else if (typeof toast.info === 'function') toast.info(message)
  }

  function isScrollNearBottom() {
    if (!messagesEl) return true
    return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 96
  }

  function scrollToBottom(force = true) {
    if (!messagesEl) return
    if (!force && !isScrollNearBottom()) return
    messagesEl.scrollTop = messagesEl.scrollHeight
  }

  function setSettingsStatus(message, state = 'info') {
    if (!settingsStatusEl) return
    settingsStatusEl.textContent = message || ''
    settingsStatusEl.hidden = !message
    if (state === 'success' || state === 'error') settingsStatusEl.dataset.state = state
    else delete settingsStatusEl.dataset.state
  }

  function setConnectionStatus(message, state = 'idle') {
    if (!connectionStatusEl) return
    connectionStatusEl.textContent = message || '未测试'
    if (state === 'testing' || state === 'success' || state === 'error') {
      connectionStatusEl.dataset.state = state
    } else {
      delete connectionStatusEl.dataset.state
    }
  }

  function setUsageHint(text) {
    lastUsageText = text || ''
    const usageEl = $('#ai-usage-hint')
    if (usageEl) usageEl.textContent = lastUsageText
  }

  // -------------------------------------------------------------------------
  // 面板布局 / 三态
  // -------------------------------------------------------------------------

  function applyPanelWidth() {
    const next = Math.round(clamp(Number(panelWidth) || DEFAULT_PANEL_WIDTH, MIN_PANEL_WIDTH, MAX_PANEL_WIDTH))
    panelWidth = next
    if (appEl) appEl.style.setProperty('--ai-panel-width', `${next}px`)
  }

  function isOverlayWidth() {
    return window.innerWidth < OVERLAY_MAX_WIDTH
  }

  function syncOverlayAttribute() {
    if (!appEl) return
    const overlay = mode === 'open' && isOverlayWidth()
    appEl.dataset.aiOverlay = overlay ? 'true' : 'false'
    if (resizer) resizer.hidden = mode !== 'open' || overlay
  }

  /** 面板开合/换态时短暂启用网格列过渡（拖拽调宽不受影响） */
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

  function setMode(nextMode, { persist = true, focus = false } = {}) {
    if (!PANEL_MODES.includes(nextMode)) return
    const previousMode = mode
    mode = nextMode
    if (previousMode !== nextMode) animateLayout()
    const open = nextMode === 'open'
    if (panel) {
      panel.hidden = nextMode === 'closed'
      panel.dataset.mode = nextMode
    }
    if (resizer) resizer.hidden = nextMode !== 'open'
    if (appEl) appEl.dataset.aiPanel = nextMode
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-pressed', String(open))
      toggleBtn.classList.toggle('is-active', open)
    }
    syncOverlayAttribute()
    if (open) {
      applyPanelWidth()
      refreshContext()
      if (focus) focusComposer()
      scrollToBottom(false)
    } else {
      closeModelMenu()
      closeHistory()
      closeCommandMenu()
      updateSelectionAction()
    }
    if (persist) deps.persistSettings?.({ aiPanelMode: nextMode })
  }

  function togglePanel() {
    if (!aiAvailable) {
      showToast('AI 功能未就绪，请更新到支持 AI 的版本', 'error')
      return
    }
    if (mode === 'open') setMode('closed')
    else setMode('open', { focus: true })
  }

  function openPanel() {
    if (!aiAvailable) {
      showToast('AI 功能未就绪，请更新到支持 AI 的版本', 'error')
      return
    }
    setMode('open', { focus: true })
  }

  function collapseToRail() {
    setMode('rail', { focus: false })
  }

  function focusComposer() {
    if (!composer) return
    try {
      composer.focus({ preventScroll: true })
    } catch {
      composer.focus()
    }
  }

  function onWindowResize() {
    if (mode === 'open') syncOverlayAttribute()
  }

  // -------------------------------------------------------------------------
  // 上下文 / 快捷提问
  // -------------------------------------------------------------------------

  function docContext() {
    try {
      return deps.getDocumentContext?.() || {}
    } catch (error) {
      console.warn('[MoDex] 读取 AI 上下文失败', error)
      return {}
    }
  }

  function refreshContext() {
    if (!contextToggle || !contextLabel) return
    const settings = currentSettings()
    const doc = docContext()
    const fileName = doc.fileName || (doc.path ? String(doc.path).split(/[\\/]/).pop() : '')
    const hasDoc = Boolean(fileName && typeof doc.content === 'string')
    const selectionText = typeof doc.selectionText === 'string' ? doc.selectionText : ''
    const wordCount = Number(doc.wordCount) || 0

    contextToggle.disabled = !hasDoc
    contextLabel.textContent = hasDoc ? `当前文档 · ${fileName}` : '未打开文档'
    const checked = Boolean(settings.aiIncludeContext) && hasDoc
    contextToggle.dataset.checked = checked ? 'true' : 'false'
    contextToggle.setAttribute('aria-pressed', String(checked))
    contextToggle.title = hasDoc
      ? checked
        ? '已启用：发送消息时附带当前文档'
        : '点击启用：发送消息时附带当前文档'
      : '未打开文档'
    if (contextMeta) {
      if (!hasDoc) contextMeta.textContent = ''
      else if (selectionChip) contextMeta.textContent = `已引用 ${selectionChip.text.length} 字 · 随下一条消息发送`
      else if (checked) contextMeta.textContent = `约 ${wordCount} 字 · 随消息发送`
      else contextMeta.textContent = `约 ${wordCount} 字`
    }

    updateQuickPrompts()
    updateWelcomeStatus()
    updateComposerPlaceholder(hasDoc, selectionText)
    updateSelectionAction()
  }

  function updateComposerPlaceholder(hasDoc, selectionText) {
    if (!composer) return
    const settings = currentSettings()
    if (!aiAvailable) composer.placeholder = 'AI 功能未就绪'
    else if (!hasKey) composer.placeholder = '配置 API Key 后开始对话'
    else if (!hasDoc) composer.placeholder = '向 AI 提问…'
    else if (selectionChip) composer.placeholder = '就引用的内容提问…'
    else if (selectionText) composer.placeholder = '选中了文字：点「添加到对话」把它引用进来，或直接提问…'
    else composer.placeholder = '向 AI 提问，或让它改写当前文档…'
    if (!settings.aiIncludeContext && hasDoc) return
  }

  // -------------------------------------------------------------------------
  // 选区浮动按钮「添加到对话」：面板打开且当前有选中文字时，贴在选区右下方
  // -------------------------------------------------------------------------

  const selectionActionBtn = $('#ai-selection-action')

  function updateSelectionAction(rect = null, { hide = false } = {}) {
    if (!selectionActionBtn) return
    // 滚动中选区位置已变，先隐藏；下一次 mouseup / 键盘操作会重新定位
    if (hide) {
      selectionActionBtn.hidden = true
      return
    }
    const doc = docContext()
    const hasSelection = Boolean(String(doc.selectionText || '').trim())
    // 已有引用 chip 时不再显示按钮（避免重复添加同一选区）
    const show = hasSelection && !selectionChip && mode === 'open' && !activeRequest
    if (!show) {
      selectionActionBtn.hidden = true
      return
    }
    // 位置：调用方传入的选区矩形（编辑器 / 预览区 mouseup 时取），否则按当前选区重新计算
    const box = rect || measureSelectionRect()
    if (box) {
      const left = Math.min(Math.max(8, box.left + box.width / 2 - 60), window.innerWidth - 136)
      const top = box.bottom + 8 + 28 > window.innerHeight ? Math.max(8, box.top - 36) : box.bottom + 8
      selectionActionBtn.style.left = `${left}px`
      selectionActionBtn.style.top = `${top}px`
    }
    selectionActionBtn.hidden = false
  }

  /** 当前选区的屏幕矩形：编辑器用 textarea 选区坐标，预览区用 window.getSelection() */
  function measureSelectionRect() {
    const doc = docContext()
    const pane = $('#preview-pane')
    if (doc.selectionFrom === 'preview' && pane && typeof window.getSelection === 'function') {
      const selection = window.getSelection()
      if (selection && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0)
        if (pane.contains(range.commonAncestorContainer.nodeType === Node.TEXT_NODE ? range.commonAncestorContainer.parentElement : range.commonAncestorContainer)) {
          const rects = range.getClientRects()
          if (rects.length) {
            const last = rects[rects.length - 1]
            return { left: last.left, right: last.right, top: last.top, bottom: last.bottom, width: last.right - last.left }
          }
        }
      }
    }
    const textarea = $('#editor')
    if (!textarea) return null
    // textarea 没有直接的选区矩形 API：用镜像 div 测量（与常见做法一致，只在需要时计算一次）
    return measureTextareaSelection(textarea)
  }

  function measureTextareaSelection(textarea) {
    const start = textarea.selectionStart
    const end = textarea.selectionEnd
    if (start === end) return null
    const style = window.getComputedStyle(textarea)
    const mirror = el('div', { className: 'ai-selection-mirror' })
    for (const key of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight', 'borderWidth', 'boxSizing', 'tabSize', 'textRendering']) {
      mirror.style[key] = style[key]
    }
    // clientWidth 含 padding 不含边框 / 滚动条；镜像用同样的 box-sizing，宽度对齐即可逐字对应换行
    mirror.style.width = `${textarea.clientWidth}px`
    mirror.style.whiteSpace = 'pre-wrap'
    mirror.style.wordWrap = 'break-word'
    mirror.textContent = textarea.value.slice(0, start)
    const tail = el('span')
    tail.textContent = textarea.value.slice(start, end)
    mirror.append(tail)
    document.body.append(mirror)
    const mirrorRect = mirror.getBoundingClientRect()
    const tailRect = tail.getBoundingClientRect()
    const textareaRect = textarea.getBoundingClientRect()
    mirror.remove()
    // 镜像与 textarea 左上角对齐后，尾部 span 的位置就是选区位置；再减去滚动偏移
    const offsetX = textareaRect.left - mirrorRect.left
    const offsetY = textareaRect.top - mirrorRect.top - textarea.scrollTop
    return {
      left: tailRect.left + offsetX,
      right: tailRect.right + offsetX,
      top: tailRect.top + offsetY,
      bottom: tailRect.bottom + offsetY,
      width: tailRect.width,
    }
  }

  // -------------------------------------------------------------------------
  // 指令（内置 + 自定义）
  // -------------------------------------------------------------------------

  /** 从设置重新加载指令列表（自定义在前）；设置变化后调用 */
  function reloadCommands() {
    const custom = sanitizeCustomCommands(currentSettings().aiCustomCommands)
    commands = mergeCommands(custom)
  }

  function commandDocState() {
    const doc = docContext()
    const fileName = doc.fileName || (doc.path ? String(doc.path).split(/[\\/]/).pop() : '')
    const selectionText = typeof doc.selectionText === 'string' ? doc.selectionText : ''
    return { hasDocument: Boolean(fileName && typeof doc.content === 'string'), hasSelection: selectionText.length > 0 }
  }

  /** 当前状态下指令是否可用；不可用时带中文原因（禁用态 title / 右键菜单 hint） */
  function commandAvailabilityFor(command) {
    if (!command) return { ok: false, reason: '指令不存在' }
    if (!aiAvailable) return { ok: false, reason: 'AI 功能未就绪' }
    if (!hasKey) return { ok: false, reason: '配置 API Key 后可用' }
    return commandAvailability(command, commandDocState())
  }

  /** 内置指令 id → 旧版 data-quick-prompt 别名，保持 e2e 选择器兼容 */
  const LEGACY_QUICK_ALIAS = Object.freeze({
    'builtin:summary': 'summary',
    'builtin:outline': 'outline',
    'builtin:polish': 'polish',
  })
  const COMMAND_ICON = Object.freeze({
    selection: 'rename',
    document: 'fileMd',
    none: 'ai',
  })
  const COMMAND_SCOPE_HINT = Object.freeze({
    selection: '选区',
    document: '文档',
    none: '通用',
  })
  const COMMAND_APPLY_LABEL = Object.freeze({
    insert: '插入',
    replace: '替换',
    append: '追加',
    document: '预览更改',
    none: '仅回答',
  })

  /** 欢迎区快捷指令卡片：指令集合/顺序不变时只更新禁用态与副标题，避免每次选区变化都重建 DOM */
  let renderedCommandKey = ''
  function renderCommandCards() {
    if (!commandListEl) return
    const selectionText = String(docContext().selectionText || '')
    const key = commands.map((command) => `${command.id}\u0000${command.label}`).join('\u0001')
    if (key !== renderedCommandKey) {
      renderedCommandKey = key
      commandListEl.replaceChildren()
      for (const command of commands) {
        const card = el('button', {
          type: 'button',
          className: 'ai-quick',
          dataset: { aiCommand: command.id },
        })
        const alias = LEGACY_QUICK_ALIAS[command.id]
        if (alias) card.dataset.quickPrompt = alias
        const icon = el('span', {
          className: `ai-quick-icon${command.builtin ? '' : ' is-custom'}`,
          html: icons[COMMAND_ICON[command.scope]] || icons.ai,
          'aria-hidden': 'true',
        })
        const sub = el('span', { className: 'ai-quick-sub' })
        if (command.id === 'builtin:polish') sub.dataset.quickPolishSub = ''
        card.append(
          icon,
          el('span', { className: 'ai-quick-text' }, [
            el('span', { className: 'ai-quick-title', text: command.label }),
            sub,
          ]),
          el('span', { className: 'ai-quick-arrow', html: icons.chevron, 'aria-hidden': 'true' })
        )
        card.addEventListener('click', () => {
          if (card.disabled) return
          void runCommand(command.id)
        })
        commandListEl.append(card)
      }
    }
    // 禁用态 / 提示 / 副标题随文档、选区、Key 状态刷新
    for (const card of commandListEl.children) {
      const command = findCommand(commands, card.dataset.aiCommand)
      if (!command) continue
      const availability = commandAvailabilityFor(command)
      card.disabled = !availability.ok
      card.title = availability.ok ? scopeTitle(command) : availability.reason
      const sub = card.querySelector('.ai-quick-sub')
      if (sub) sub.textContent = cardSubtitle(command, selectionText)
    }
  }

  function scopeTitle(command) {
    const scope =
      command.scope === 'selection' ? '附带选中内容' : command.scope === 'document' ? '附带当前文档' : '不附带文档'
    const apply = COMMAND_APPLY_LABEL[command.apply] || '仅回答'
    const target =
      command.apply === 'replace'
        ? '（可替换选区）'
        : command.apply === 'insert'
          ? '（可插入到光标）'
          : command.apply === 'document'
            ? '（逐处预览后应用）'
            : ''
    return `${scope} · 回答${apply}${target}`
  }

  function cardSubtitle(command, selectionText) {
    if (command.id === 'builtin:polish') {
      return selectionText ? `已选 ${selectionText.length} 字` : '先在编辑器中选中文字'
    }
    const scope = COMMAND_SCOPE_HINT[command.scope] || '通用'
    const apply = COMMAND_APPLY_LABEL[command.apply] || '仅回答'
    return `${scope} · 回答${apply}`
  }

  function updateQuickPrompts() {
    // 兼容入口：指令卡片禁用态随文档/选区/Key 变化刷新
    renderCommandCards()
  }

  /**
   * 执行指令：组装消息并发送。
   * - scope=selection → context 只带选区（selectionOnly），记录选区位置供「替换选区」
   * - scope=document → 强制附带当前文档
   * - 用户消息 = 指令 prompt（apply≠none 时已含「只输出正文」约束）
   */
  async function runCommand(commandId) {
    const command = findCommand(commands, commandId)
    if (!command) {
      showToast('指令不存在', 'error')
      return false
    }
    const availability = commandAvailabilityFor(command)
    if (!availability.ok) {
      showToast(availability.reason, 'info')
      if (!hasKey && aiAvailable) openSettings()
      return false
    }
    if (activeRequest) {
      showToast('正在生成上一条回答，请先停止', 'info')
      return false
    }
    if (mode !== 'open') setMode('open', { focus: false })
    const doc = docContext()
    const userText = buildCommandPrompt(command)
    // 选区类指令：先把选区放进引用 chip 再发送，用户在输入框上方能看到本次附带了什么
    let selectionTarget = null
    if (command.scope === 'selection') {
      if (typeof doc.selectionText !== 'string' || !doc.selectionText.trim()) {
        showToast('请先在文档中选中文字', 'info')
        return false
      }
      selectionTarget = doc.selectionFrom === 'editor' ? selectionTargetFromDoc(doc) : null
      setSelectionChip(doc.selectionText, { label: selectionLabel(doc), target: selectionTarget })
    }
    await sendMessage(userText, {
      commandId: command.id,
      applyMode: command.apply,
      forceContext: command.scope === 'document',
      selectionOnly: command.scope === 'selection',
      selectionTarget,
    })
    return true
  }

  /** 把当前选区记录为可校验的替换目标（发送时快照；回答回来时 app.js 会比对原文与文档） */
  function selectionTargetFromDoc(doc) {
    const start = Number.isInteger(doc.selectionStart) ? doc.selectionStart : null
    const end = Number.isInteger(doc.selectionEnd) ? doc.selectionEnd : null
    return {
      start,
      end,
      text: String(doc.selectionText || ''),
      // 发送时的文档路径（未命名文档为 null）；回答回来时若已切换文档则拒绝替换
      path: doc.path || null,
      fileName: doc.fileName || '',
    }
  }

  /** 输入框「/」命令菜单：显示全部指令，当前不可用的禁用并显示原因 */
  function renderCommandMenu(filter = '') {
    if (!commandMenuEl) return
    commandMenuEl.replaceChildren()
    const keyword = String(filter || '').trim().toLowerCase()
    const visible = commands.filter((command) => !keyword || command.label.toLowerCase().includes(keyword))
    if (!visible.length) {
      commandMenuEl.append(el('li', { className: 'ai-history-empty', text: '没有匹配的指令' }))
      return
    }
    const groups = [
      ['自定义', visible.filter((command) => !command.builtin)],
      ['内置', visible.filter((command) => command.builtin)],
    ]
    for (const [title, list] of groups) {
      if (!list.length) continue
      if (groups.filter(([, items]) => items.length).length > 1) {
        commandMenuEl.append(el('li', { className: 'ai-cmd-group', text: title }))
      }
      for (const command of list) {
        const availability = commandAvailabilityFor(command)
        const row = el('li', { className: 'ai-cmd-row', dataset: { aiCommand: command.id } })
        const button = el('button', {
          type: 'button',
          className: 'ai-pop-row',
          disabled: !availability.ok,
          title: availability.ok ? scopeTitle(command) : availability.reason,
        })
        button.append(
          el('span', { className: 'ai-pop-icon', html: icons[COMMAND_ICON[command.scope]] || icons.ai }),
          el('span', { className: 'ai-pop-text' }, [
            el('span', { className: 'ai-pop-title', text: command.label }),
            el('span', {
              className: 'ai-pop-sub',
              text: availability.ok ? `${COMMAND_SCOPE_HINT[command.scope]} · ${COMMAND_APPLY_LABEL[command.apply]}` : availability.reason,
            }),
          ])
        )
        row.append(button)
        row.addEventListener('click', () => {
          if (!availability.ok) return
          closeCommandMenu()
          void runCommand(command.id)
        })
        commandMenuEl.append(row)
      }
    }
    const manage = el('li')
    const manageBtn = el('button', { type: 'button', className: 'ai-pop-row' })
    manageBtn.append(
      el('span', { className: 'ai-pop-icon', html: icons.settings }),
      el('span', { className: 'ai-pop-text' }, [el('span', { className: 'ai-pop-title', text: '管理指令…' })])
    )
    manageBtn.addEventListener('click', () => {
      closeCommandMenu()
      openCommandsDialog()
    })
    manage.append(manageBtn)
    commandMenuEl.append(manage)
  }

  function openCommandMenu(filter = '') {
    if (!commandMenuEl) return
    closeModelMenu()
    closeHistory()
    commandMenuOpen = true
    commandMenuEl.hidden = false
    renderCommandMenu(filter)
    // 贴着输入框上方弹出：textarea 会自动增高，按实际位置定位而不是写死 bottom
    if (panel && composer) {
      const panelRect = panel.getBoundingClientRect()
      const composerRect = composer.closest('.ai-composer-wrap')?.getBoundingClientRect() || composer.getBoundingClientRect()
      const maxBelow = Math.max(0, panelRect.bottom - composerRect.top - 6)
      commandMenuEl.style.left = `${Math.max(8, composerRect.left - panelRect.left)}px`
      commandMenuEl.style.top = 'auto'
      commandMenuEl.style.bottom = `${Math.max(8, panelRect.bottom - composerRect.top + 4)}px`
      commandMenuEl.style.maxHeight = `${Math.min(300, Math.max(120, maxBelow))}px`
    }
  }

  function closeCommandMenu() {
    if (!commandMenuEl || !commandMenuOpen) return
    commandMenuOpen = false
    commandMenuEl.hidden = true
  }

  /** 输入框内容变化：以 / 开头（且仅在首行首字）时打开命令菜单，否则关闭 */
  function syncCommandMenuWithComposer() {
    if (!composer) return
    const value = composer.value
    const match = value.match(/^\/([^\n]*)$/)
    if (!match) {
      closeCommandMenu()
      return
    }
    openCommandMenu(match[1])
  }

  // -------------------------------------------------------------------------
  // 指令管理弹窗（增删改 / 导入导出）
  // -------------------------------------------------------------------------

  function customCommands() {
    return sanitizeCustomCommands(currentSettings().aiCustomCommands)
  }

  function persistCustomCommands(list) {
    const cleaned = sanitizeCustomCommands(list)
    deps.persistSettings?.({ aiCustomCommands: cleaned })
    reloadCommands()
    renderCommandCards()
    return cleaned
  }

  function openCommandsDialog() {
    if (!commandsOverlay) return
    closeModelMenu()
    closeHistory()
    closeCommandMenu()
    commandsOverlay.hidden = false
    renderCommandsDialog()
    const label = commandsOverlay.querySelector('#ai-cmd-label')
    if (label) {
      try {
        label.focus({ preventScroll: true })
      } catch {
        label.focus()
      }
    }
  }

  function closeCommandsDialog() {
    if (!commandsOverlay) return
    commandsOverlay.hidden = true
    const status = commandsOverlay.querySelector('#ai-commands-status')
    if (status) {
      status.hidden = true
      status.textContent = ''
    }
  }

  function setCommandsStatus(message, state = 'info') {
    const status = commandsOverlay?.querySelector('#ai-commands-status')
    if (!status) return
    status.textContent = message || ''
    status.hidden = !message
    status.dataset.state = state
  }

  function readCommandForm() {
    if (!commandsOverlay) return null
    const label = commandsOverlay.querySelector('#ai-cmd-label')?.value.trim() || ''
    const prompt = commandsOverlay.querySelector('#ai-cmd-prompt')?.value.trim() || ''
    const scope = commandsOverlay.querySelector('#ai-cmd-scope')?.value || 'none'
    const apply = commandsOverlay.querySelector('#ai-cmd-apply')?.value || 'none'
    const id = commandsOverlay.querySelector('#ai-cmd-id')?.value || ''
    return { id, label, prompt, scope, apply }
  }

  function fillCommandForm(command = null) {
    if (!commandsOverlay) return
    const set = (selector, value) => {
      const node = commandsOverlay.querySelector(selector)
      if (node) node.value = value
    }
    set('#ai-cmd-id', command?.id || '')
    set('#ai-cmd-label', command?.label || '')
    set('#ai-cmd-prompt', command?.prompt || '')
    set('#ai-cmd-scope', COMMAND_SCOPES.includes(command?.scope) ? command.scope : 'selection')
    set('#ai-cmd-apply', COMMAND_APPLIES.includes(command?.apply) ? command.apply : 'replace')
  }

  function renderCommandsDialog() {
    if (!commandsBody) return
    commandsBody.replaceChildren()
    const list = customCommands()
    if (!list.length) {
      commandsBody.append(
        el('p', { className: 'ai-commands-empty', text: '还没有自定义指令。在下方填写并「添加指令」，或导入 JSON。' })
      )
    }
    for (const command of list) {
      const row = el('div', { className: 'ai-cmd-item', dataset: { aiCustomCommand: command.id } })
      const main = el('div', { className: 'ai-cmd-item-main' })
      main.append(
        el('span', { className: 'ai-cmd-item-title', text: command.label }),
        el('span', {
          className: 'ai-cmd-item-meta',
          text: `${COMMAND_SCOPE_HINT[command.scope]} · ${COMMAND_APPLY_LABEL[command.apply]} · ${command.id}`,
        }),
        el('span', { className: 'ai-cmd-item-prompt', text: command.prompt })
      )
      const actions = el('div', { className: 'ai-cmd-item-actions' })
      const editBtn = el('button', { type: 'button', className: 'ai-btn ai-btn-ghost', dataset: { cmdEdit: command.id }, text: '编辑' })
      const deleteBtn = el('button', { type: 'button', className: 'ai-btn ai-btn-danger', dataset: { cmdDelete: command.id }, text: '删除' })
      editBtn.addEventListener('click', () => {
        fillCommandForm(command)
        setCommandsStatus(`正在编辑「${command.label}」，修改后点「保存指令」`, 'info')
      })
      deleteBtn.addEventListener('click', () => {
        persistCustomCommands(customCommands().filter((item) => item.id !== command.id))
        renderCommandsDialog()
        setCommandsStatus(`已删除「${command.label}」`, 'success')
        showToast('已删除指令', 'success')
      })
      actions.append(editBtn, deleteBtn)
      row.append(main, actions)
      commandsBody.append(row)
    }
    if (list.length >= MAX_CUSTOM_COMMANDS) {
      commandsBody.append(el('p', { className: 'ai-field-hint', text: `已达上限 ${MAX_CUSTOM_COMMANDS} 条，删除后才能继续添加。` }))
    }
    fillCommandForm(null)
  }

  function saveCommandFromForm() {
    const form = readCommandForm()
    if (!form) return
    const label = form.label.slice(0, COMMAND_LABEL_MAX).trim()
    const prompt = form.prompt.slice(0, COMMAND_PROMPT_MAX).trim()
    if (!label) {
      setCommandsStatus('名称不能为空', 'error')
      return
    }
    if (!prompt) {
      setCommandsStatus('提示词不能为空', 'error')
      return
    }
    if (!COMMAND_SCOPES.includes(form.scope) || !COMMAND_APPLIES.includes(form.apply)) {
      setCommandsStatus('作用域或回答去向不合法', 'error')
      return
    }
    const list = customCommands()
    let id = form.id.trim()
    const editing = Boolean(id && list.some((item) => item.id === id))
    if (!editing) {
      // 新增：用 label 派生一个合法 id（非法字符替换为 -，冲突时追加序号）
      id = label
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
      id = unique.slice(0, 40)
      if (list.length >= MAX_CUSTOM_COMMANDS) {
        setCommandsStatus(`自定义指令已达上限 ${MAX_CUSTOM_COMMANDS} 条`, 'error')
        return
      }
      list.push({ id, label, prompt, scope: form.scope, apply: form.apply })
    } else {
      const index = list.findIndex((item) => item.id === id)
      list[index] = { ...list[index], label, prompt, scope: form.scope, apply: form.apply }
    }
    const cleaned = persistCustomCommands(list)
    renderCommandsDialog()
    setCommandsStatus(editing ? `已保存「${label}」` : `已添加「${label}」`, 'success')
    showToast(editing ? '已保存指令' : '已添加指令', 'success')
  }

  function exportCommands() {
    const text = serializeCommands(customCommands())
    void copyText(text).then((ok) => {
      if (ok) {
        setCommandsStatus(`已复制 ${customCommands().length} 条指令的 JSON，可粘贴到文件保存`, 'success')
        showToast('指令 JSON 已复制到剪贴板', 'success')
      } else {
        setCommandsStatus('复制失败', 'error')
      }
    })
  }

  function importCommandsFromText(text) {
    const result = parseCommandsImport(text)
    if (!result.ok) {
      setCommandsStatus(`导入失败：${result.error}`, 'error')
      return
    }
    if (!result.commands.length) {
      setCommandsStatus('导入内容里没有合法指令', 'error')
      return
    }
    const merged = mergeImported(customCommands(), result.commands)
    persistCustomCommands(merged)
    renderCommandsDialog()
    const note = result.skipped > 0 ? `，跳过 ${result.skipped} 条非法项` : ''
    setCommandsStatus(`已导入 ${result.commands.length} 条指令${note}`, 'success')
    showToast('指令已导入', 'success')
  }

  function openImportCommands() {
    if (!commandsOverlay) return
    const input = commandsOverlay.querySelector('#ai-cmd-import-file')
    if (!input) return
    if (typeof input.showPicker === 'function') {
      try {
        input.showPicker()
        return
      } catch {
        /* 用户取消或环境不支持，退回 click() */
      }
    }
    input.click()
  }

  function updateWelcomeStatus() {
    if (!welcomeStatus) return
    welcomeStatus.replaceChildren()
    let message = ''
    let showConfig = false
    if (!aiAvailable) {
      message = 'AI 功能未就绪：请确认应用已完整更新。'
    } else if (!hasKey) {
      message = '尚未配置 API Key。'
      showConfig = true
    } else if (!docContext().fileName) {
      message = '打开一个文档后，可让 AI 总结、润色或续写内容。'
    }
    welcomeStatus.hidden = !message
    if (!message) return
    welcomeStatus.append(document.createTextNode(message))
    if (showConfig) {
      const button = el('button', { type: 'button', text: '配置 AI 设置' })
      button.addEventListener('click', () => openSettings())
      welcomeStatus.append(button)
    }
  }

  function toggleContext() {
    const doc = docContext()
    if (!doc.fileName) {
      showToast('请先打开一个文档', 'info')
      return
    }
    const settings = currentSettings()
    const next = !settings.aiIncludeContext
    deps.persistSettings?.({ aiIncludeContext: next })
    settings.aiIncludeContext = next
    refreshContext()
  }

  function insertContextReference() {
    const doc = docContext()
    if (!composer) return
    if (!doc.fileName) {
      showToast('请先打开一个文档', 'info')
      return
    }
    const settings = currentSettings()
    if (!settings.aiIncludeContext) {
      deps.persistSettings?.({ aiIncludeContext: true })
      settings.aiIncludeContext = true
      refreshContext()
    }
    composer.focus()
  }

  // -------------------------------------------------------------------------
  // 模型
  // -------------------------------------------------------------------------

  function renderModelMenu() {
    if (!modelMenu) return
    const active = currentModel()
    modelMenu.replaceChildren()
    for (const model of models) {
      const row = el('li', { dataset: { modelId: model.id } })
      if (model.id === active) row.dataset.checked = 'true'
      const button = el('button', { type: 'button', className: 'ai-pop-row' })
      button.append(
        el('span', { className: 'ai-pop-text' }, [
          el('span', { className: 'ai-pop-title', text: model.label || model.id }),
          el('span', { className: 'ai-pop-sub', text: model.description || model.id }),
        ]),
        el('span', {
          className: 'ai-pop-check',
          text: model.id === active ? '✓' : '',
          'aria-hidden': 'true',
        })
      )
      row.append(button)
      // 整行可点，兼容 e2e 直接点击 li[data-model-id] 的情况
      row.addEventListener('click', (event) => {
        event.preventDefault()
        selectModel(model.id)
        closeModelMenu()
      })
      modelMenu.append(row)
    }
    modelMenu.append(el('li', { className: 'ai-pop-sep', role: 'separator' }))
    const settingsRow = el('li')
    const settingsButton = el('button', { type: 'button', className: 'ai-pop-row' })
    settingsButton.append(
      el('span', { className: 'ai-pop-icon', html: icons.settings }),
      el('span', { className: 'ai-pop-text' }, [el('span', { className: 'ai-pop-title', text: 'AI 设置…' })])
    )
    settingsButton.addEventListener('click', () => {
      closeModelMenu()
      openSettings()
    })
    settingsRow.append(settingsButton)
    modelMenu.append(settingsRow)
  }

  function updateModelLabel() {
    if (modelLabel) modelLabel.textContent = findModel(currentModel()).label
    if (modelButton) modelButton.title = `${findModel(currentModel()).label} · 切换模型`
  }

  function renderModelSelect() {
    if (!modelSelect) return
    modelSelect.replaceChildren()
    for (const model of models) {
      modelSelect.append(el('option', { value: model.id, text: model.label || model.id }))
    }
    modelSelect.value = currentModel()
  }

  /** 按当前设置回填「上下文窗口 / 最大输出 token / 思考等级」，非法或缺失值回落默认 */
  function applyGenerationControls() {
    const settings = currentSettings()
    if (contextWindowSelect) {
      contextWindowSelect.value = CONTEXT_WINDOW_OPTIONS.includes(settings.aiContextWindow)
        ? settings.aiContextWindow
        : DEFAULT_CONTEXT_WINDOW
    }
    if (maxOutputSelect) {
      maxOutputSelect.value = String(snapOutputTokens(settings.aiMaxOutputTokens))
    }
    if (reasoningEffortSelect) {
      reasoningEffortSelect.value = REASONING_EFFORT_OPTIONS.includes(settings.aiReasoningEffort)
        ? settings.aiReasoningEffort
        : DEFAULT_REASONING_EFFORT
    }
  }

  function selectModel(modelId, { persist = true } = {}) {
    if (!models.some((model) => model.id === modelId)) return
    const settings = currentSettings()
    settings.aiModel = modelId
    if (currentSession) currentSession.model = modelId
    if (persist) deps.persistSettings?.({ aiModel: modelId })
    updateModelLabel()
    renderModelMenu()
    renderModelSelect()
  }

  function toggleModelMenu() {
    if (!modelMenu) return
    if (modelMenuOpen) {
      closeModelMenu()
      return
    }
    closeHistory()
    renderModelMenu()
    modelMenuOpen = true
    modelMenu.hidden = false
    if (modelButton) modelButton.setAttribute('aria-expanded', 'true')
  }

  function closeModelMenu() {
    if (!modelMenu || !modelMenuOpen) return
    modelMenuOpen = false
    modelMenu.hidden = true
    if (modelButton) modelButton.setAttribute('aria-expanded', 'false')
  }

  // -------------------------------------------------------------------------
  // 会话 / 历史
  // -------------------------------------------------------------------------

  function createSession(firstText) {
    const title = String(firstText || '').replace(/\s+/g, ' ').trim().slice(0, TITLE_LIMIT) || '新对话'
    return {
      id: genId('s'),
      title,
      model: currentModel(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [],
    }
  }

  function sessionSnapshot() {
    return buildSessionSnapshot(currentSession, { fallbackModel: currentModel() })
  }

  async function saveCurrentSession() {
    if (!aiApi || typeof aiApi.saveSession !== 'function') return
    const snapshot = sessionSnapshot()
    if (!snapshot || !snapshot.messages.length) return
    try {
      await aiApi.saveSession(snapshot)
      await refreshSessions({ silent: true })
    } catch (error) {
      console.warn('[MoDex] 保存 AI 会话失败', error)
    }
  }

  async function refreshSessions({ silent = false } = {}) {
    if (!aiApi || typeof aiApi.listSessions !== 'function') {
      renderSessionMini([])
      return
    }
    try {
      const result = await aiApi.listSessions()
      if (result && result.ok === false) throw new Error(result.error || '读取历史失败')
      sessions = Array.isArray(result?.sessions) ? result.sessions.slice(0, 200) : []
      renderSessionMini(sessions)
      if (historyOpen) renderHistory()
    } catch (error) {
      if (!silent) console.warn('[MoDex] 读取 AI 历史失败', error)
      renderSessionMini(sessions)
    }
  }

  function renderSessionMini(list) {
    if (!sessionMini) return
    const recent = (list || []).slice(0, 3)
    sessionMini.replaceChildren()
    sessionMini.hidden = recent.length === 0
    if (!recent.length) return
    sessionMini.append(el('div', { className: 'ai-session-mini-title', text: '最近对话' }))
    for (const session of recent) {
      const row = el('button', { type: 'button', className: 'ai-session-mini-row' })
      row.append(
        el('span', { html: icons.clock, 'aria-hidden': 'true' }),
        el('span', { className: 'ai-session-mini-text', text: session.title || '未命名对话' }),
        el('span', { className: 'ai-session-mini-time', text: formatRelative(session.updatedAt) })
      )
      row.addEventListener('click', () => restoreSession(session.id))
      sessionMini.append(row)
    }
  }

  function renderHistory() {
    if (!historyPopover) return
    historyPopover.replaceChildren()
    if (!sessions.length) {
      historyPopover.append(el('p', { className: 'ai-history-empty', text: '还没有历史对话' }))
      return
    }
    for (const session of sessions) {
      const row = el('li', { className: 'ai-history-row', dataset: { sessionId: session.id } })
      const main = el('button', { type: 'button', className: 'ai-history-main' })
      main.append(
        el('span', { className: 'ai-history-title', text: session.title || '未命名对话' }),
        el('span', {
          className: 'ai-history-meta',
          text: `${formatRelative(session.updatedAt)}${session.messageCount ? ` · ${session.messageCount} 条` : ''}`,
        })
      )
      const deleteBtn = el('button', {
        type: 'button',
        className: 'ai-history-delete',
        dataset: { sessionDelete: session.id },
        title: '删除对话',
        'aria-label': '删除对话',
      })
      deleteBtn.innerHTML = icons.trash
      deleteBtn.addEventListener('click', (event) => {
        event.stopPropagation()
        void deleteSession(session.id)
      })
      row.append(main, deleteBtn)
      // 整行可点（删除按钮已 stopPropagation），兼容 e2e 点击 li[data-session-id]
      row.addEventListener('click', (event) => {
        if (event.target instanceof Element && event.target.closest('[data-session-delete]')) return
        restoreSession(session.id)
      })
      historyPopover.append(row)
    }
  }

  function openHistory() {
    if (!historyPopover) return
    if (historyOpen) {
      closeHistory()
      return
    }
    closeModelMenu()
    historyOpen = true
    historyPopover.hidden = false
    historyPopover.replaceChildren(el('p', { className: 'ai-history-empty', text: '加载中…' }))
    void refreshSessions({ silent: true }).then(() => {
      if (historyOpen) renderHistory()
    })
  }

  function closeHistory() {
    if (!historyPopover || !historyOpen) return
    historyOpen = false
    historyPopover.hidden = true
  }

  async function restoreSession(sessionId) {
    if (!aiApi || typeof aiApi.getSession !== 'function') return
    if (activeRequest) {
      showToast('请先停止当前生成', 'info')
      return
    }
    closeHistory()
    closeModelMenu()
    try {
      const result = await aiApi.getSession(sessionId)
      if (!result || result.ok === false || !result.session) throw new Error(result?.error || '会话不存在')
      currentSession = {
        id: result.session.id,
        title: result.session.title || '未命名对话',
        model: result.session.model || currentModel(),
        createdAt: result.session.createdAt || Date.now(),
        updatedAt: result.session.updatedAt || Date.now(),
        messages: Array.isArray(result.session.messages) ? result.session.messages.slice() : [],
      }
      if (currentSession.model) selectModel(currentSession.model, { persist: false })
      renderSession()
      setMode('open', { focus: true })
    } catch (error) {
      showToast(`读取对话失败：${error?.message || error}`, 'error')
    }
  }

  async function deleteSession(sessionId) {
    if (!aiApi || typeof aiApi.deleteSession !== 'function') return
    try {
      await aiApi.deleteSession(sessionId)
      sessions = sessions.filter((session) => session.id !== sessionId)
      if (currentSession?.id === sessionId) resetConversation()
      renderSessionMini(sessions)
      if (historyOpen) renderHistory()
    } catch (error) {
      showToast(`删除对话失败：${error?.message || error}`, 'error')
    }
  }

  function renderSession() {
    if (!messagesEl || !welcomeEl) return
    if (welcomeEl.parentElement !== messagesEl) messagesEl.append(welcomeEl)
    messagesEl.replaceChildren(welcomeEl)
    const messages = currentSession?.messages || []
    for (const message of messages) {
      if (message.status === 'streaming') continue
      const article = renderMessage(message)
      if (article) messagesEl.append(article)
    }
    welcomeEl.hidden = messages.length > 0
    scrollToBottom(true)
    updateWelcomeStatus()
  }

  function resetConversation() {
    currentSession = null
    lastFailedRequest = null
    pendingNewChat = false
    pendingRestoreId = null
    clearSelectionChip()
    if (messagesEl && welcomeEl) {
      messagesEl.replaceChildren(welcomeEl)
      welcomeEl.hidden = false
    }
    refreshContext()
    refreshSessions({ silent: true })
    focusComposer()
  }

  function newChat() {
    closeModelMenu()
    closeHistory()
    if (activeRequest) {
      pendingNewChat = true
      requestStop()
      return
    }
    resetConversation()
  }

  // -------------------------------------------------------------------------
  // 消息渲染
  // -------------------------------------------------------------------------

  function buildMeta(message) {
    const meta = el('div', { className: 'ai-msg-meta' })
    if (message.role === 'user') {
      // 显示这条消息随附了什么上下文，让「选中即附带」对用户可见
      const contextTag = userContextTag(message)
      if (contextTag) {
        meta.append(
          el('span', { className: 'ai-msg-context', dataset: { contextKind: contextTag.kind }, text: contextTag.label })
        )
      }
      meta.append(el('span', { text: formatTime(message.createdAt) }))
    } else {
      meta.append(
        el('span', { html: icons.ai, className: 'ai-msg-meta-icon', 'aria-hidden': 'true' }),
        el('span', { className: 'ai-msg-model', text: findModel(message.model || currentModel()).label }),
        el('span', { text: '·' }),
        el('span', { text: formatTime(message.createdAt) })
      )
    }
    return meta
  }

  /** 用户消息的上下文角标：选中内容 / 当前文档；没有上下文返回 null */
  function userContextTag(message) {
    const kind = typeof message.contextKind === 'string' ? message.contextKind : 'none'
    if (kind === 'selection') return { kind, label: '已附选中内容' }
    if (kind === 'document') return { kind, label: '已附当前文档' }
    return null
  }

  function ensureReasoning(article, message) {
    if (!article || !message) return null
    const existing = article.querySelector('.ai-reasoning')
    if (!message.reasoning) {
      if (existing) existing.remove()
      return null
    }
    let details = existing
    if (!details) {
      details = el('details', { className: 'ai-reasoning', dataset: { reasoning: '' } })
      details.append(
        el('summary', { text: '已深度思考' }),
        el('div', { className: 'ai-reasoning-body' })
      )
      const body = article.querySelector('.ai-msg-body')
      if (body) article.insertBefore(details, body)
      else article.append(details)
    }
    const summary = details.querySelector('summary')
    if (summary) {
      const duration = formatDuration(message.durationMs)
      summary.textContent = duration ? `已深度思考 ${duration}` : '已深度思考'
    }
    const body = details.querySelector('.ai-reasoning-body')
    if (body) body.textContent = message.reasoning
    return details
  }

  function decorateCodeBlocks(container) {
    if (!container) return
    for (const pre of container.querySelectorAll('pre')) {
      if (pre.querySelector('.ai-code-copy')) continue
      const button = el('button', { type: 'button', className: 'ai-code-copy', title: '复制代码' })
      button.innerHTML = `${icons.copy}<span>复制</span>`
      button.addEventListener('click', async (event) => {
        event.stopPropagation()
        const code = pre.querySelector('code')
        const text = code ? code.textContent : pre.textContent
        await safeCopy(text)
      })
      pre.append(button)
    }
  }

  async function safeCopy(text) {
    try {
      await copyText(String(text ?? ''))
      showToast('已复制', 'success')
    } catch (error) {
      showToast('复制失败', 'error')
      console.warn('[MoDex] 复制失败', error)
    }
  }

  function ensureUsage(article, message) {
    let usage = article.querySelector('.ai-msg-usage')
    if (!usage) {
      usage = el('div', { className: 'ai-msg-usage' })
      article.append(usage)
    }
    usage.textContent = usageText(message)
    usage.hidden = !usage.textContent
    return usage
  }

  function usageText(message) {
    if (!message) return ''
    if (message.status === 'streaming') return ''
    if (message.status === 'cancelled') return '已停止生成'
    if (message.status === 'error') return message.error?.code ? `错误代码 ${message.error.code}` : ''
    if (message.status === 'incomplete') return message.incompleteReason ? `回答被截断：${message.incompleteReason}` : '回答被截断'
    const usage = message.usage || {}
    const parts = []
    if (usage.input) parts.push(`输入 ${Number(usage.input).toLocaleString('en-US')}`)
    if (usage.output) parts.push(`输出 ${Number(usage.output).toLocaleString('en-US')}`)
    const tokens = parts.length ? `${parts.join(' · ')} tokens` : ''
    const duration = formatDuration(message.durationMs)
    return [tokens, duration].filter(Boolean).join(' · ')
  }

  function renderErrorCard(message) {
    const error = humanError(message.error)
    const card = el('div', { className: 'ai-error-card', dataset: { errorCode: error.code } })
    const title = el('div', { className: 'ai-error-title' })
    title.innerHTML = `${icons.alert}<span>请求失败</span>`
    const description = el('p', { className: 'ai-error-message', text: error.message })
    const actions = el('div', { className: 'ai-error-actions' })
    const retry = el('button', {
      type: 'button',
      className: 'ai-error-btn',
      dataset: { retry: '' },
      text: '重试',
    })
    actions.append(retry)
    if (['AUTH', 'NO_KEY', 'BALANCE', 'INVALID_REQUEST'].includes(error.code)) {
      const openSettingsBtn = el('button', {
        type: 'button',
        className: 'ai-error-btn ai-error-link',
        dataset: { openSettings: '' },
        text: '打开 AI 设置',
      })
      actions.append(openSettingsBtn)
    }
    card.append(title, description, actions)
    return card
  }

  function renderMessage(message) {
    if (!message) return null
    const article = el('article', {
      className: 'ai-msg',
      dataset: { role: message.role, status: message.status || 'done', messageId: message.id },
    })
    article.append(buildMeta(message))
    if (message.role === 'assistant') ensureReasoning(article, message)
    const body = el('div', {
      className: message.role === 'assistant' ? 'ai-msg-body ai-markdown' : 'ai-msg-body',
    })
    article.append(body)

    if (message.role === 'user') {
      body.textContent = message.content
      return article
    }

    if (message.status === 'error' && message.error) {
      if (message.content) {
        body.innerHTML = renderMarkdown(message.content)
        decorateCodeBlocks(body)
      }
      article.append(renderErrorCard(message))
    } else {
      body.innerHTML = message.content ? renderMarkdown(message.content) : ''
      decorateCodeBlocks(body)
    }
    if (message.status === 'streaming') {
      body.append(el('span', { className: 'ai-stream-cursor', 'aria-hidden': 'true' }))
    }
    ensureUsage(article, message)
    article.append(buildMessageActions(message))
    return article
  }

  /**
   * 回答操作行：复制 / 替换选区 / 插入到光标 / 追加到文末。
   * 点击统一由 #ai-messages 的事件委托处理（见 bindEvents），此处只挂 data-* 标记。
   * - 复制：有正文即显示
   * - 替换选区：仅当本次回答对应一个选区快照（selectionTarget）且去向不是插入/追加
   *   （会话恢复后快照不落盘，因此历史回答没有此按钮）
   * - 插入到光标：任何回答都可插入（通用）
   * - 追加到文末：去向为追加或仅回答时显示
   * 去向对应的按钮加 ai-msg-action-primary 强调。
   */
  function buildMessageActions(message) {
    const actions = el('div', { className: 'ai-msg-actions' })
    if (!message.content) return actions
    const copy = el('button', { type: 'button', className: 'ai-msg-action', dataset: { copy: '' } })
    copy.innerHTML = `${icons.copy}<span>复制</span>`
    actions.append(copy)
    if (message.status === 'error') return actions
    const canWrite = typeof deps.applyAiResult === 'function'
    const applyMode = COMMAND_APPLIES.includes(message.applyMode) ? message.applyMode : 'none'
    const primary = (mode) => `ai-msg-action${applyMode === mode ? ' ai-msg-action-primary' : ''}`
    if (message.selectionTarget && (applyMode === 'replace' || applyMode === 'none')) {
      const replace = el('button', {
        type: 'button',
        className: primary('replace'),
        dataset: { applyAi: 'replace' },
        title: canWrite ? '用回答替换发送时选中的原文（可撤销）' : '当前版本不支持写回文档',
      })
      replace.innerHTML = `${icons.rename}<span>替换选区</span>`
      replace.disabled = !canWrite
      actions.append(replace)
    }
    const insert = el('button', {
      type: 'button',
      className: primary('insert'),
      dataset: { applyAi: 'insert' },
      title: canWrite ? '在编辑器光标处插入回答正文（可撤销）' : '当前版本不支持写回文档',
    })
    insert.innerHTML = `${icons.arrowDown}<span>插入到光标</span>`
    insert.disabled = !canWrite
    actions.append(insert)
    if (applyMode === 'append' || applyMode === 'none') {
      const append = el('button', {
        type: 'button',
        className: primary('append'),
        dataset: { applyAi: 'append' },
        title: canWrite ? '把回答正文追加到文档末尾（可撤销）' : '当前版本不支持写回文档',
      })
      append.innerHTML = `${icons.plus}<span>追加到文末</span>`
      append.disabled = !canWrite
      actions.append(append)
    }
    // 预览更改：对所有可写回的回答开放（diff 逐块勾选 / 编辑后应用）
    const review = el('button', {
      type: 'button',
      className: applyMode === 'document' ? 'ai-msg-action ai-msg-action-primary' : 'ai-msg-action',
      dataset: { reviewAi: '' },
      title: canWrite ? '查看将修改哪些行，逐处勾选后再写入' : '当前版本不支持写回文档',
    })
    review.innerHTML = `${icons.list}<span>${applyMode === 'document' ? '预览更改…' : '预览更改'}</span>`
    review.disabled = !canWrite
    actions.append(review)
    // 重新生成：对已结束的回答用同一上下文再问一次
    if (['done', 'incomplete', 'cancelled'].includes(message.status)) {
      const regenerate = el('button', {
        type: 'button',
        className: 'ai-msg-action',
        dataset: { regenerateAi: '' },
        title: '用同样的提问与引用再生成一次',
      })
      regenerate.innerHTML = `${icons.refresh}<span>重新生成</span>`
      actions.append(regenerate)
    }
    return actions
  }

  function updateAssistantMessage(article, message) {
    if (!article) return
    article.dataset.status = message.status
    const body = article.querySelector('.ai-msg-body')
    if (body) {
      body.innerHTML = message.content ? renderMarkdown(message.content) : ''
      decorateCodeBlocks(body)
      if (message.status === 'streaming') {
        body.append(el('span', { className: 'ai-stream-cursor', 'aria-hidden': 'true' }))
      }
    }
    ensureReasoning(article, message)
    if (message.status === 'error' && message.error) {
      const existing = article.querySelector('.ai-error-card')
      if (existing) existing.remove()
      article.append(renderErrorCard(message))
    }
    if (message.status !== 'streaming') ensureUsage(article, message)

    let actions = article.querySelector('.ai-msg-actions')
    if (message.status === 'streaming') {
      if (actions) actions.remove()
      return
    }
    const fresh = buildMessageActions(message)
    if (actions) actions.replaceWith(fresh)
    else if (fresh.childElementCount) article.append(fresh)
  }

  // -------------------------------------------------------------------------
  // 发送 / 流式事件
  // -------------------------------------------------------------------------

  function buildMessagesForRequest() {
    if (!currentSession) return []
    return currentSession.messages
      .filter(
        (message) =>
          message &&
          (message.role === 'user' || message.role === 'assistant') &&
          message.status !== 'streaming' &&
          message.status !== 'error' &&
          String(message.content || '').trim()
      )
      .map((message) => ({ role: message.role, content: String(message.content) }))
  }

  /**
   * 组装随消息发送的上下文。优先级：
   * 1. 输入框里有「引用 chip」（用户点了「添加到对话」或指令自动放入）→ 带 chip 里的选区快照
   * 2. 指令要求只带选区（selectionOnly）但 chip 为空 → 用当前实时选区兜底
   * 3. 「当前文档」开关打开或指令要求带文档 → 带整篇
   * 不再隐式附带实时选区：选区必须经 chip 显式加入，用户在发送前能看到并移除。
   */
  function buildSendContext({ forceContext = false, selectionOnly = false, context: presetContext = null } = {}) {
    // 失败重试：直接复用上次的上下文，不再从 chip / 实时选区重新推导
    if (presetContext && typeof presetContext.content === 'string') return presetContext
    const doc = docContext()
    const settings = currentSettings()
    const chip = selectionChip
    if (chip && chip.text.trim()) {
      return { fileName: chip.label, content: chip.text, kind: 'selection' }
    }
    const selectionText = String(doc.selectionText || '')
    if (selectionOnly) {
      if (!selectionText.trim()) return undefined
      return { fileName: selectionLabel(doc), content: selectionText, kind: 'selection' }
    }
    if (!forceContext && !settings.aiIncludeContext) return undefined
    if (!doc.fileName || typeof doc.content !== 'string' || !doc.content.trim()) return undefined
    return { fileName: doc.fileName, content: doc.content, kind: 'document' }
  }

  function selectionLabel(doc) {
    return doc.fileName ? `选中内容 · ${doc.fileName}` : '选中内容'
  }

  // -------------------------------------------------------------------------
  // 引用 chip：选中文本 →「添加到对话」→ 输入框上方的显式引用（可移除，发送后消耗）
  // -------------------------------------------------------------------------

  /** 当前 chip：{ text, label, target }；target 为编辑器来源的选区快照（供「替换选区」），预览来源为 null */
  let selectionChip = null
  const composerChips = $('#ai-composer-chips')

  function renderSelectionChip() {
    if (!composerChips) return
    if (!selectionChip) {
      composerChips.replaceChildren()
      composerChips.hidden = true
      return
    }
    const chip = selectionChip
    composerChips.hidden = false
    composerChips.replaceChildren()
    const node = el('span', { className: 'ai-quote-chip', dataset: { quoteChip: '' }, title: chip.text.slice(0, 400) })
    const preview = chip.text.replace(/\s+/g, ' ').trim()
    const shown = preview.length > 80 ? `${preview.slice(0, 80)}…` : preview
    node.append(
      el('span', { className: 'ai-quote-chip-icon', html: icons.rename, 'aria-hidden': 'true' }),
      el('span', { className: 'ai-quote-chip-text' }, [
        el('span', { className: 'ai-quote-chip-label', text: chip.label }),
        el('span', { className: 'ai-quote-chip-preview', text: shown }),
      ]),
      el('span', { className: 'ai-quote-chip-count', text: `${chip.text.length} 字` })
    )
    const remove = el('button', { type: 'button', className: 'ai-quote-chip-remove', dataset: { quoteChipRemove: '' }, title: '移除引用', 'aria-label': '移除引用' })
    remove.innerHTML = icons.close
    remove.addEventListener('click', () => {
      clearSelectionChip()
      focusComposer()
    })
    node.append(remove)
    composerChips.append(node)
  }

  function setSelectionChip(text, { label = '选中内容', target = null } = {}) {
    const content = String(text ?? '')
    if (!content.trim()) {
      clearSelectionChip()
      return false
    }
    selectionChip = { text: content, label, target }
    renderSelectionChip()
    // 同步上下文 chip 的说明与输入框提示（「已引用 N 字 · 随下一条消息发送」）
    refreshContext()
    return true
  }

  function clearSelectionChip() {
    selectionChip = null
    renderSelectionChip()
    refreshContext()
  }

  /**
   * 把当前选区加入对话（浮动按钮 / 右键菜单「添加到对话」入口）。
   * 编辑器来源带位置快照，回答后可「替换选区」；预览来源只有文本。
   * 面板未打开时先打开，让用户看到 chip。
   */
  function addSelectionToComposer() {
    const doc = docContext()
    const text = String(doc.selectionText || '')
    if (!text.trim()) {
      showToast('请先在文档中选中文字', 'info')
      return false
    }
    const target = doc.selectionFrom === 'editor' ? selectionTargetFromDoc(doc) : null
    if (!setSelectionChip(text, { label: selectionLabel(doc), target })) return false
    if (mode !== 'open') setMode('open', { focus: false })
    focusComposer()
    return true
  }

  function setGenerating(generating) {
    if (sendBtn) {
      sendBtn.hidden = generating
      sendBtn.disabled = generating
    }
    if (stopBtn) {
      stopBtn.hidden = !generating
      stopBtn.disabled = false
      const label = stopBtn.querySelector('span:last-child')
      if (label) label.textContent = '停止生成'
    }
    if (hintEl) hintEl.textContent = generating ? HINT_GENERATING : HINT_NORMAL
    if (panel) panel.dataset.generating = generating ? 'true' : 'false'
    if (railMark) railMark.classList.toggle('is-generating', generating)
    updateSelectionAction()
  }

  function resetComposer() {
    if (!composer) return
    composer.value = ''
    autosizeComposer()
  }

  function autosizeComposer() {
    if (!composer) return
    composer.style.height = 'auto'
    const next = Math.min(132, Math.max(38, composer.scrollHeight))
    composer.style.height = `${next}px`
  }

  async function sendMessage(text, options = {}) {
    const content = String(text ?? '').trim()
    // 重新生成 / 失败重试（appendUser=false）不要求有新文本，直接复用上次的 messages
    if (!content && options.appendUser !== false) return
    if (!aiApi) {
      showToast('AI 功能未就绪，请更新到支持 AI 的版本', 'error')
      return
    }
    if (activeRequest) {
      showToast('正在生成上一条回答，请先停止', 'info')
      return
    }
    if (!hasKey) {
      showToast('请先在 AI 设置中配置 API Key', 'error')
      openSettings()
      return
    }

    if (!currentSession) currentSession = createSession(content || '重新生成')
    // 先算上下文与选区快照，用户消息上要显示「已附选中内容 / 已附当前文档」
    const context = buildSendContext(options)
    const contextKind = context ? (context.kind || 'document') : 'none'
    // 替换目标：chip 带的位置快照优先；其次指令显式传入的；实时选区不再隐式作为目标
    const selectionTarget =
      (selectionChip && selectionChip.target) || (options.selectionTarget && options.selectionTarget.text ? options.selectionTarget : null)
    if (options.appendUser !== false) {
      const userMessage = {
        id: genId('m'),
        role: 'user',
        content,
        status: 'done',
        createdAt: Date.now(),
        contextKind,
        commandId: options.commandId || null,
      }
      currentSession.messages.push(userMessage)
      currentSession.updatedAt = Date.now()
      if (welcomeEl) welcomeEl.hidden = true
      const article = renderMessage(userMessage)
      if (article) messagesEl.append(article)
      scrollToBottom(true)
    }

    // 重新生成时直接复用当初的 messages（已剔除被移除的回答）；否则从会话重建
    const messages = Array.isArray(options.messages) && options.messages.length ? options.messages : buildMessagesForRequest()
    if (!messages.length) return
    const applyMode = COMMAND_APPLIES.includes(options.applyMode) ? options.applyMode : 'none'
    const command = options.commandId ? findCommand(commands, options.commandId) : null
    const assistantMessage = {
      id: genId('m'),
      role: 'assistant',
      model: currentModel(),
      content: '',
      reasoning: '',
      status: 'streaming',
      createdAt: Date.now(),
      usage: null,
      error: null,
      // 写回相关（不落盘）：默认去向 + 选区快照；指令名用于消息头角标
      applyMode,
      selectionTarget,
      commandId: command?.id || null,
      // 重新生成用：本次请求的输入（不落盘）
      requestMessages: messages,
      requestContext: context || null,
    }
    currentSession.messages.push(assistantMessage)
    currentSession.updatedAt = Date.now()
    const article = renderMessage(assistantMessage)
    if (article) messagesEl.append(article)
    if (welcomeEl) welcomeEl.hidden = true
    scrollToBottom(true)

    const requestId = genId('req')
    const request = {
      requestId,
      message: assistantMessage,
      article,
      content: '',
      reasoning: '',
      messages,
      context,
      text: content,
      forceContext: Boolean(options.forceContext),
      selectionOnly: Boolean(options.selectionOnly),
      commandId: command?.id || null,
      applyMode,
      selectionTarget,
      renderTimer: null,
      renderPending: false,
      cancelTimer: null,
    }
    activeRequest = request
    lastFailedRequest = {
      text: content,
      forceContext: Boolean(options.forceContext),
      selectionOnly: Boolean(options.selectionOnly),
      commandId: request.commandId,
      applyMode,
      selectionTarget: request.selectionTarget,
      // 失败重试时直接复用本次上下文（chip 发送后已消耗，不能再从 chip 读）
      context,
    }
    setGenerating(true)
    resetComposer()
    // 引用 chip 随本条消息消耗；重试失败时用 lastFailedRequest.context 复原
    clearSelectionChip()
    setUsageHint('')
    scrollToBottom(true)

    const payload = { requestId, model: currentModel(), messages }
    if (context) payload.context = context
    try {
      const result = await aiApi.send(payload)
      if (result && result.ok === false) {
        finishFailed(request, result.error || result)
      }
    } catch (error) {
      finishFailed(request, { code: 'NETWORK', message: error?.message || '请求失败', retryable: true })
    }
  }

  function scheduleRequestRender(request) {
    if (!request || request.renderPending) return
    request.renderPending = true
    request.renderTimer = setTimeout(() => {
      request.renderPending = false
      request.renderTimer = null
      if (activeRequest !== request) return
      updateAssistantMessage(request.article, request.message)
      scrollToBottom(false)
    }, streamRenderInterval(request.content.length))
  }

  function flushRequestRender(request) {
    if (!request) return
    if (request.renderTimer) {
      clearTimeout(request.renderTimer)
      request.renderTimer = null
    }
    request.renderPending = false
    updateAssistantMessage(request.article, request.message)
  }

  function finishSuccess(request, payload) {
    if (!request) return
    request.message.status = 'done'
    request.message.content = request.content
    request.message.reasoning = request.reasoning
    request.message.usage = payload?.usage || { input: 0, output: 0, total: 0 }
    request.message.durationMs =
      Number(payload?.durationMs) || Math.max(0, Date.now() - (request.message.createdAt || Date.now()))
    flushRequestRender(request)
    setUsageHint(usageText(request.message))
    finishRequest()
    void saveCurrentSession()
  }

  function finishIncomplete(request, payload) {
    if (!request) return
    request.message.status = 'incomplete'
    request.message.content = request.content
    request.message.reasoning = request.reasoning
    request.message.usage = payload?.usage || { input: 0, output: 0, total: 0 }
    request.message.incompleteReason = payload?.reason || '达到输出上限'
    request.message.durationMs =
      Number(payload?.durationMs) || Math.max(0, Date.now() - (request.message.createdAt || Date.now()))
    flushRequestRender(request)
    finishRequest()
    void saveCurrentSession()
  }

  function finishCancelled(request) {
    if (!request) return
    request.message.status = 'cancelled'
    request.message.content = request.content
    request.message.reasoning = request.reasoning
    flushRequestRender(request)
    finishRequest()
    void saveCurrentSession()
    if (pendingNewChat) {
      pendingNewChat = false
      resetConversation()
    } else if (pendingRestoreId) {
      const id = pendingRestoreId
      pendingRestoreId = null
      void restoreSession(id)
    }
  }

  function finishFailed(request, errorPayload) {
    if (!request) return
    const error = humanError(errorPayload)
    request.message.status = 'error'
    request.message.content = request.content
    request.message.reasoning = request.reasoning
    request.message.error = error
    flushRequestRender(request)
    finishRequest()
    void saveCurrentSession()
  }

  function finishRequest() {
    if (activeRequest?.cancelTimer) clearTimeout(activeRequest.cancelTimer)
    activeRequest = null
    setGenerating(false)
  }

  function handleAiEvent(payload) {
    if (!payload || typeof payload !== 'object') return
    const request = activeRequest
    if (!request || payload.requestId !== request.requestId) return
    switch (payload.type) {
      case 'started': {
        // 主进程按上下文窗口裁剪了文档/历史、或按窗口压缩了输出上限时提示用户
        const meta = payload.meta
        if (meta && (meta.truncated || Number(meta.droppedMessages) > 0)) {
          const parts = []
          if (meta.truncated) parts.push(`当前文档裁剪至 ${Number(meta.contextChars) || 0} 字`)
          if (Number(meta.droppedMessages) > 0) parts.push(`省略 ${Number(meta.droppedMessages)} 条较早消息`)
          showToast(`上下文预算：${parts.join('；')}`, 'info')
        }
        const configuredOutput = Number(currentSettings().aiMaxOutputTokens) || 0
        const effectiveOutput = meta ? Number(meta.maxOutputTokens) || 0 : 0
        if (configuredOutput > 0 && effectiveOutput > 0 && effectiveOutput !== configuredOutput) {
          showToast(`输出上限按当前窗口调整为 ${effectiveOutput} token`, 'info')
        }
        break
      }
      case 'text_delta':
        request.content += String(payload.delta || '')
        request.message.content = request.content
        scheduleRequestRender(request)
        break
      case 'reasoning_delta':
        request.reasoning += String(payload.delta || '')
        request.message.reasoning = request.reasoning
        request.message.durationMs = 0
        scheduleRequestRender(request)
        break
      case 'completed':
        finishSuccess(request, payload)
        break
      case 'incomplete':
        finishIncomplete(request, payload)
        break
      case 'cancelled':
        finishCancelled(request)
        break
      case 'failed':
        finishFailed(request, payload.error)
        break
      default:
        break
    }
  }

  async function requestStop() {
    const request = activeRequest
    if (!request || !aiApi) return
    if (request.cancelTimer) return
    if (stopBtn) {
      stopBtn.disabled = true
      const label = stopBtn.querySelector('span:last-child')
      if (label) label.textContent = '停止中…'
    }
    try {
      await aiApi.cancel(request.requestId)
    } catch (error) {
      console.warn('[MoDex] 取消 AI 请求失败', error)
    }
    // 兜底：若主进程未回 cancelled 事件，本地按已停止处理，避免按钮卡死
    request.cancelTimer = setTimeout(() => {
      if (activeRequest === request) finishCancelled(request)
    }, 2500)
  }

  /**
   * 重新生成：用该回答当初的 messages（含提问与引用）再请求一次。
   * 实现为「移除这条回答 → 以 appendUser=false 重发」；若它后面还有消息，则移除其后全部
   * （重新生成意味着后续对话基于新回答）。会话未恢复 requestMessages 时（历史会话）提示无法重新生成。
   */
  async function regenerateMessage(article) {
    const messageId = article?.dataset.messageId
    if (!currentSession || activeRequest) return
    const index = currentSession.messages.findIndex((item) => item.id === messageId)
    if (index < 0) return
    const target = currentSession.messages[index]
    if (target.role !== 'assistant') return
    if (!Array.isArray(target.requestMessages) || !target.requestMessages.length) {
      showToast('这条回答来自历史会话，无法重新生成', 'info')
      return
    }
    const messages = target.requestMessages
    const context = target.requestContext || undefined
    const applyMode = target.applyMode
    const selectionTarget = target.selectionTarget
    const commandId = target.commandId
    // 移除这条回答及其后的全部消息（DOM 与内存）
    const removed = currentSession.messages.splice(index)
    for (const item of removed) {
      const node = messagesEl?.querySelector(`[data-message-id="${item.id}"]`)
      if (node) node.remove()
    }
    await sendMessage('', {
      appendUser: false,
      messages,
      context,
      applyMode,
      selectionTarget,
      commandId,
    })
  }

  function retryLast() {
    if (!lastFailedRequest || activeRequest) return
    if (!currentSession) return
    const lastMessage = currentSession.messages[currentSession.messages.length - 1]
    if (lastMessage && lastMessage.role === 'assistant' && lastMessage.status === 'error') {
      currentSession.messages.pop()
      const article = messagesEl?.querySelector(`[data-message-id="${lastMessage.id}"]`)
      if (article) article.remove()
    }
    const request = lastFailedRequest
    lastFailedRequest = null
    void sendMessage(request.text, {
      appendUser: false,
      forceContext: request.forceContext,
      selectionOnly: request.selectionOnly,
      commandId: request.commandId,
      applyMode: request.applyMode,
      selectionTarget: request.selectionTarget,
      context: request.context || undefined,
    })
  }

  /**
   * 回答写回文档：找到消息，交给 ai-apply 模块（直接写回或 diff 预览）。
   * replace 用消息上的选区快照；insert/append 由 app.js 取当前光标 / 文末。
   */
  function applyAnswerToDocument(article, mode) {
    const messageId = article?.dataset.messageId
    const message = currentSession?.messages.find((item) => item.id === messageId)
    return aiApply.applyAnswer(message, mode)
  }

  /**
   * 「预览更改」：对回答与原文做行级 diff，弹窗逐块勾选 / 编辑后应用。
   * 原文来源：消息带选区快照 → 选区文本；applyMode=document → 当前文档全文；否则当前选区（无则整篇）。
   */
  function reviewAnswerChanges(article) {
    const messageId = article?.dataset.messageId
    const message = currentSession?.messages.find((item) => item.id === messageId)
    if (!message) return
    if (typeof deps.applyAiResult !== 'function') {
      showToast('当前版本不支持写回文档', 'error')
      return
    }
    const doc = docContext()
    const fullDocument = message.applyMode === 'document' || !message.selectionTarget
    const original = fullDocument ? String(doc.content || '') : String(message.selectionTarget.text || '')
    const target = fullDocument
      ? { path: doc.path || null }
      : { ...message.selectionTarget, path: message.selectionTarget.path ?? doc.path ?? null }
    void aiApply.openDiffReview({
      original,
      modified: message.content,
      mode: fullDocument ? 'document' : 'replace',
      target,
      title: fullDocument ? `应用更改 · ${doc.fileName || '文档'}` : '应用更改 · 选中内容',
    })
  }

  // -------------------------------------------------------------------------
  // 设置弹窗
  // -------------------------------------------------------------------------

  function updateKeyUi() {
    if (keyClear) keyClear.hidden = !hasKey
    if (keyInput) {
      keyInput.value = ''
      keyInput.placeholder = hasKey ? maskedKey || '已配置 API Key' : '尚未配置 API Key'
    }
    if (testConnectionBtn) testConnectionBtn.disabled = !aiAvailable
    refreshContext()
    updateWelcomeStatus()
  }

  /** 复位「清除密钥」的二次确认状态（弹窗开关与真正清除后都要调用） */
  function resetClearConfirm() {
    clearConfirming = false
    if (clearConfirmTimer) {
      clearTimeout(clearConfirmTimer)
      clearConfirmTimer = null
    }
    if (keyClear) keyClear.textContent = '清除密钥'
  }

  function openSettings() {
    if (!settingsOverlay) return
    closeModelMenu()
    closeHistory()
    // 重开设置时必须复位二次确认，否则残留的「再次点击确认」会让一次点击就清掉密钥
    resetClearConfirm()
    settingsOverlay.hidden = false
    updateKeyUi()
    renderModelSelect()
    applyGenerationControls()
    setConnectionStatus('未测试')
    setSettingsStatus('')
    if (keyInput) {
      keyInput.value = ''
      try {
        keyInput.focus({ preventScroll: true })
      } catch {
        keyInput.focus()
      }
    }
  }

  function closeSettings() {
    if (!settingsOverlay) return
    settingsOverlay.hidden = true
    setSettingsStatus('')
    if (keySave) keySave.disabled = false
    resetClearConfirm()
  }

  async function saveKeyAndVerify() {
    if (!aiApi) {
      setSettingsStatus('AI 功能未就绪', 'error')
      return
    }
    const raw = String(keyInput?.value || '').trim()
    if (!raw && !hasKey) {
      setSettingsStatus('请先输入 API Key', 'error')
      return
    }
    if (keySave) {
      keySave.disabled = true
      keySave.textContent = '验证中…'
    }
    setSettingsStatus('')
    try {
      if (raw) {
        if (typeof aiApi.setKey !== 'function') throw new Error('当前版本不支持保存密钥')
        const result = await aiApi.setKey(raw)
        if (!result || result.ok === false) throw new Error(result?.error?.message || result?.error || '保存失败')
        hasKey = Boolean(result.hasKey ?? true)
        maskedKey = result.maskedKey || maskedKey
        if (keyInput) keyInput.value = ''
        updateKeyUi()
      }
      const test = await testConnection({ silent: true })
      if (!test) throw new Error('连接测试未通过')
      setConnectionStatus(test.message, 'success')
      showToast('AI 已就绪', 'success')
      closeSettings()
    } catch (error) {
      const message = error?.message || String(error) || '保存或验证失败'
      setConnectionStatus(message, 'error')
      setSettingsStatus(message, 'error')
    } finally {
      if (keySave) {
        keySave.disabled = false
        keySave.textContent = '保存并验证'
      }
    }
  }

  async function testConnection({ silent = false } = {}) {
    if (!aiApi || typeof aiApi.testConnection !== 'function') {
      const message = '当前版本不支持连接测试'
      setConnectionStatus(message, 'error')
      return null
    }
    if (!hasKey && !(keyInput && keyInput.value.trim())) {
      const message = '请先配置 API Key'
      setConnectionStatus(message, 'error')
      if (!silent) setSettingsStatus(message, 'error')
      return null
    }
    setConnectionStatus('测试中…', 'testing')
    if (testConnectionBtn) testConnectionBtn.disabled = true
    try {
      const result = await aiApi.testConnection()
      if (!result || result.ok === false) {
        throw new Error(result?.error?.message || result?.error || '连接失败')
      }
      const latency = Number(result.latencyMs) || 0
      const message = latency ? `连接成功 · ${latency}ms` : '连接成功'
      setConnectionStatus(message, 'success')
      return { ok: true, message, latencyMs: latency }
    } catch (error) {
      const message = error?.message || '连接失败'
      setConnectionStatus(message, 'error')
      if (!silent) setSettingsStatus(message, 'error')
      return null
    } finally {
      if (testConnectionBtn) testConnectionBtn.disabled = false
    }
  }

  async function clearKey() {
    if (!aiApi || typeof aiApi.clearKey !== 'function') return
    if (!clearConfirming) {
      clearConfirming = true
      if (keyClear) keyClear.textContent = '再次点击确认'
      if (clearConfirmTimer) clearTimeout(clearConfirmTimer)
      clearConfirmTimer = setTimeout(() => resetClearConfirm(), 3000)
      return
    }
    resetClearConfirm()
    try {
      await aiApi.clearKey()
      hasKey = false
      maskedKey = ''
      updateKeyUi()
      setConnectionStatus('未测试')
      setSettingsStatus('已清除本机保存的 API Key', 'success')
    } catch (error) {
      setSettingsStatus(`清除失败：${error?.message || error}`, 'error')
    }
  }

  // -------------------------------------------------------------------------
  // 初始化
  // -------------------------------------------------------------------------

  function bindEvents() {
    toggleBtn?.addEventListener('click', () => togglePanel())
    $('#ai-expand')?.addEventListener('click', () => openPanel())
    $('#ai-collapse')?.addEventListener('click', () => collapseToRail())
    $('#ai-new-chat')?.addEventListener('click', () => newChat())
    $('#ai-rail-new-chat')?.addEventListener('click', () => {
      setMode('open', { focus: false })
      newChat()
    })
    historyBtn?.addEventListener('click', () => openHistory())
    $('#ai-rail-history')?.addEventListener('click', () => {
      setMode('open', { focus: false })
      openHistory()
    })
    modelButton?.addEventListener('click', () => toggleModelMenu())
    $('#ai-settings-open')?.addEventListener('click', () => openSettings())
    settingsClose?.addEventListener('click', () => closeSettings())
    sendBtn?.addEventListener('click', () => {
      if (activeRequest) return
      void sendMessage(composer?.value || '')
    })
    stopBtn?.addEventListener('click', () => requestStop())
    contextToggle?.addEventListener('click', () => toggleContext())
    $('#ai-context-insert')?.addEventListener('click', () => insertContextReference())
    selectionActionBtn?.addEventListener('click', () => addSelectionToComposer())
    // mousedown 不抢焦点：保住编辑器 / 预览区的选区，点击后才能读到选中文字
    selectionActionBtn?.addEventListener('mousedown', (event) => event.preventDefault())
    $('#ai-settings')?.addEventListener('click', (event) => {
      if (event.target === settingsOverlay) closeSettings()
    })
    keySave?.addEventListener('click', () => saveKeyAndVerify())
    keyClear?.addEventListener('click', () => clearKey())
    testConnectionBtn?.addEventListener('click', () => void testConnection())
    modelSelect?.addEventListener('change', () => {
      selectModel(modelSelect.value)
    })
    contextWindowSelect?.addEventListener('change', () => {
      const value = CONTEXT_WINDOW_OPTIONS.includes(contextWindowSelect.value)
        ? contextWindowSelect.value
        : DEFAULT_CONTEXT_WINDOW
      contextWindowSelect.value = value
      deps.persistSettings?.({ aiContextWindow: value })
    })
    maxOutputSelect?.addEventListener('change', () => {
      const value = clampOutputTokens(maxOutputSelect.value)
      maxOutputSelect.value = String(value)
      deps.persistSettings?.({ aiMaxOutputTokens: value })
    })
    reasoningEffortSelect?.addEventListener('change', () => {
      const value = REASONING_EFFORT_OPTIONS.includes(reasoningEffortSelect.value)
        ? reasoningEffortSelect.value
        : DEFAULT_REASONING_EFFORT
      reasoningEffortSelect.value = value
      deps.persistSettings?.({ aiReasoningEffort: value })
    })
    settingsOverlay?.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeSettings()
      }
    })

    composer?.addEventListener('input', () => {
      autosizeComposer()
      syncCommandMenuWithComposer()
    })
    composer?.addEventListener('keydown', (event) => {
      if (event.isComposing || event.keyCode === 229) return
      // 「/」菜单打开时：↑↓ 选择、Enter 确认、Esc 关闭
      if (commandMenuOpen && commandMenuEl) {
        const rows = [...commandMenuEl.querySelectorAll('li.ai-cmd-row:not([disabled]) button:not([disabled])')]
        const current = commandMenuEl.querySelector('li.ai-cmd-row.is-active button')
        let index = rows.indexOf(current)
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          if (!rows.length) return
          index = event.key === 'ArrowDown' ? (index + 1) % rows.length : (index - 1 + rows.length) % rows.length
          for (const row of commandMenuEl.querySelectorAll('li.ai-cmd-row')) row.classList.remove('is-active')
          rows[index].closest('li').classList.add('is-active')
          rows[index].focus()
          return
        }
        if (event.key === 'Enter' && !event.shiftKey && index >= 0) {
          event.preventDefault()
          const row = rows[index].closest('li')
          row?.click()
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          closeCommandMenu()
          return
        }
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        if (!sendBtn?.hidden) void sendMessage(composer.value)
      }
      // Backspace 删到开头时同步关闭「/」菜单
      if (event.key === 'Backspace') {
        commandMenuTimer = setTimeout(() => syncCommandMenuWithComposer(), 0)
      }
    })
    composer?.addEventListener('blur', () => {
      // 延迟关闭，允许点击菜单项（mousedown 先于 blur 触发 click 前完成）
      commandMenuTimer = setTimeout(() => {
        if (commandMenuOpen && document.activeElement !== commandMenuEl?.querySelector('button:focus')) closeCommandMenu()
      }, 120)
    })
    composer?.addEventListener('focus', () => syncCommandMenuWithComposer())

    // 拖拽面板左缘调整宽度（320–560，结束持久化）
    if (resizer) {
      makeDragResizer(resizer, {
        onStart: () => {
          dragStartWidth = panelWidth
        },
        onDrag: ({ dx }) => {
          if (mode !== 'open') return
          panelWidth = Math.round(clamp(dragStartWidth - dx, MIN_PANEL_WIDTH, MAX_PANEL_WIDTH))
          applyPanelWidth()
        },
        onEnd: () => {
          if (mode !== 'open' || !deps.persistSettings) return
          deps.persistSettings({ aiPanelWidth: panelWidth })
        },
      })
    }

    // 快捷指令卡片在 renderCommandCards 内各自绑定点击（见指令区块），此处不再按 data-quick-prompt 委托

    commandsOpenBtn?.addEventListener('click', () => openCommandsDialog())
    commandsClose?.addEventListener('click', () => closeCommandsDialog())
    commandsOverlay
      ?.querySelector('#ai-cmd-save')
      ?.addEventListener('click', () => saveCommandFromForm())
    commandsOverlay?.querySelector('#ai-cmd-export')?.addEventListener('click', () => exportCommands())
    commandsOverlay?.querySelector('#ai-cmd-import')?.addEventListener('click', () => openImportCommands())
    const importFile = commandsOverlay?.querySelector('#ai-cmd-import-file')
    importFile?.addEventListener('change', async () => {
      const file = importFile.files?.[0]
      if (!file) return
      try {
        const text = await file.text()
        importCommandsFromText(text)
      } catch (error) {
        setCommandsStatus(`读取文件失败：${error?.message || error}`, 'error')
      } finally {
        importFile.value = ''
      }
    })
    commandsOverlay?.querySelector('#ai-cmd-import-paste')?.addEventListener('click', async () => {
      try {
        const text = await navigator.clipboard.readText()
        importCommandsFromText(text)
      } catch {
        setCommandsStatus('无法读取剪贴板，请用「导入文件」', 'error')
      }
    })
    commandsOverlay?.addEventListener('click', (event) => {
      if (event.target === commandsOverlay) closeCommandsDialog()
    })
    commandsOverlay?.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeCommandsDialog()
      }
    })

    messagesEl?.addEventListener('click', (event) => {
      const source = event.target instanceof Element ? event.target : null
      if (!source) return
      const copyButton = source.closest('[data-copy]')
      if (copyButton) {
        const article = copyButton.closest('.ai-msg')
        const messageId = article?.dataset.messageId
        const message = currentSession?.messages.find((item) => item.id === messageId)
        if (message) void safeCopy(message.content)
        return
      }
      const applyButton = source.closest('[data-apply-ai]')
      if (applyButton) {
        if (applyButton.disabled) return
        applyAnswerToDocument(applyButton.closest('.ai-msg'), applyButton.dataset.applyAi)
        return
      }
      const reviewButton = source.closest('[data-review-ai]')
      if (reviewButton) {
        if (reviewButton.disabled) return
        reviewAnswerChanges(reviewButton.closest('.ai-msg'))
        return
      }
      const regenerateButton = source.closest('[data-regenerate-ai]')
      if (regenerateButton) {
        void regenerateMessage(regenerateButton.closest('.ai-msg'))
        return
      }
      const retryButton = source.closest('[data-retry]')
      if (retryButton) {
        retryLast()
        return
      }
      const settingsButton = source.closest('[data-open-settings]')
      if (settingsButton) openSettings()
    })

    document.addEventListener('click', (event) => {
      const source = event.target instanceof Element ? event.target : null
      if (!source) return
      if (modelMenuOpen && !source.closest('#ai-model-menu') && !source.closest('#ai-model-button')) {
        closeModelMenu()
      }
      // 历史弹层由多处触发（面板头部按钮、侧条 rail 按钮），任一触发点都不应被当作「外部点击」
      if (historyOpen && !source.closest(HISTORY_TRIGGER_SELECTOR)) {
        closeHistory()
      }
    })

    panel?.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return
      if (commandMenuOpen) {
        event.preventDefault()
        event.stopPropagation()
        closeCommandMenu()
        return
      }
      if (modelMenuOpen) {
        event.preventDefault()
        event.stopPropagation()
        closeModelMenu()
        return
      }
      if (historyOpen) {
        event.preventDefault()
        event.stopPropagation()
        closeHistory()
        return
      }
      if (activeRequest) {
        event.preventDefault()
        event.stopPropagation()
        requestStop()
        return
      }
      if (mode === 'open') {
        event.preventDefault()
        event.stopPropagation()
        setMode('closed')
      }
    })

    window.addEventListener('resize', onWindowResize)
    // 窗口 resize 事件在合成/遮挡场景下可能被合并或延迟；视口尺寸变化用 ResizeObserver 兜底
    if (typeof ResizeObserver === 'function') {
      viewportObserver = new ResizeObserver(() => onWindowResize())
      viewportObserver.observe(document.documentElement)
    }
  }

  async function loadBootstrap() {
    if (!aiApi) {
      aiAvailable = false
      setGenerating(false)
      updateKeyUi()
      updateWelcomeStatus()
      updateQuickPrompts()
      return
    }
    try {
      const info = await aiApi.bootstrap()
      if (info && info.ok !== false) {
        if (Array.isArray(info.models) && info.models.length) models = info.models.slice()
        if (info.provider?.name) providerName = info.provider.name
        if (info.defaultModel) defaultModelId = info.defaultModel
        hasKey = Boolean(info.hasKey)
        maskedKey = info.maskedKey || ''
      } else if (info?.error) {
        showToast(`读取 AI 配置失败：${info.error?.message || info.error}`, 'error')
      }
    } catch (error) {
      console.warn('[MoDex] AI bootstrap 失败', error)
      showToast(`读取 AI 配置失败：${error?.message || error}`, 'error')
    }
    aiAvailable = true
    renderModelMenu()
    renderModelSelect()
    updateModelLabel()
    updateKeyUi()
    updateWelcomeStatus()
    updateQuickPrompts()
    await refreshSessions({ silent: true })
  }

  function subscribeEvents() {
    if (!aiApi || typeof aiApi.onEvent !== 'function') return
    try {
      const unsubscribe = aiApi.onEvent((payload) => handleAiEvent(payload))
      if (typeof unsubscribe === 'function') unsubscribeEvent = unsubscribe
    } catch (error) {
      console.warn('[MoDex] 订阅 AI 事件失败', error)
    }
  }

  function initFromSettings() {
    const settings = currentSettings()
    panelWidth = clamp(Number(settings.aiPanelWidth) || DEFAULT_PANEL_WIDTH, MIN_PANEL_WIDTH, MAX_PANEL_WIDTH)
    applyPanelWidth()
    const initialMode = PANEL_MODES.includes(settings.aiPanelMode) ? settings.aiPanelMode : 'closed'
    setMode(initialMode, { persist: false, focus: false })
    reloadCommands()
    refreshContext()
    updateWelcomeStatus()
    updateQuickPrompts()
    renderModelSelect()
    updateModelLabel()
    applyGenerationControls()
  }

  function destroy() {
    destroyed = true
    const request = activeRequest
    activeRequest = null
    if (request) {
      if (request.renderTimer) clearTimeout(request.renderTimer)
      if (request.cancelTimer) clearTimeout(request.cancelTimer)
      try {
        aiApi?.cancel?.(request.requestId)
      } catch {
        /* ignore */
      }
    }
    if (commandMenuTimer) clearTimeout(commandMenuTimer)
    if (typeof unsubscribeEvent === 'function') {
      try {
        unsubscribeEvent()
      } catch {
        /* ignore */
      }
      unsubscribeEvent = null
    }
    window.removeEventListener('resize', onWindowResize)
    if (viewportObserver) {
      viewportObserver.disconnect()
      viewportObserver = null
    }
    setGenerating(false)
  }

  // -------------------------------------------------------------------------
  // 启动
  // -------------------------------------------------------------------------

  bindEvents()
  initFromSettings()
  subscribeEvents()
  void loadBootstrap().then(() => {
    initFromSettings()
  })

  // 面板初始化后主动同步一次当前文档上下文
  refreshContext()

  return {
    toggle: () => togglePanel(),
    open: () => openPanel(),
    close: () => setMode('closed'),
    collapse: () => collapseToRail(),
    expand: () => openPanel(),
    refreshContext: () => refreshContext(),
    refreshSessions: () => refreshSessions({ silent: true }),
    openSettings: () => openSettings(),
    openCommands: () => openCommandsDialog(),
    /** 当前指令列表（自定义在前、内置在后），供编辑器右键菜单渲染 */
    getCommands: () => commands.map((command) => ({ ...command })),
    /** 指令在当前文档状态下是否可用 { ok, reason? } */
    commandAvailability: (command) => commandAvailabilityFor(command),
    /** 执行指令（发送消息）；返回是否已发起 */
    runCommand: (commandId) => runCommand(commandId),
    /** 把当前选中文本作为引用加入输入框（浮动按钮 / 右键菜单入口） */
    addSelectionToComposer: () => addSelectionToComposer(),
    /** 选区变化后刷新「添加到对话」浮动按钮；{ hide: true } 用于滚动中临时隐藏 */
    updateSelectionAction: (rect, options) => updateSelectionAction(rect, options),
    /** 从设置重新加载指令列表（设置被外部更新后调用） */
    reloadCommands: () => {
      reloadCommands()
      renderCommandCards()
    },
    getMode: () => mode,
    get currentSession() {
      return currentSession
    },
    get generating() {
      return Boolean(activeRequest)
    },
    destroy,
  }
}
