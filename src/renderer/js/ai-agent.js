/**
 * MoDex · AI 编辑 Agent（渲染层）
 *
 * 把「用户明确要求 AI 改文档」这件事收口为一个可替换的接口：
 *
 *   agent.edit({ instruction, mode, contextScope }) → 审阅态（review）
 *
 * 写回语义：「scope = 附带内容；apply = 回答去向」。
 * - mode='replace'  ：回答是选区的新文本，diff 以选区为原文；keep 用 applyAiResult('replace', …, 选区 target)
 * - mode='insert'   ：回答插入到光标处（有选区时插到选区末尾），diff 以整篇文档为原文；keep 写回整篇
 * - mode='append'   ：回答追加到文末，diff 以整篇文档为原文；keep 写回整篇
 * - mode='document' ：回答是完整新文，diff 以整篇文档为原文；keep 写回整篇
 * 任何写回类指令都先进入审阅态（保留 / 撤销 / 重新生成），由用户确认后才写回文档。
 *
 * 本期实现是「约定式 Agent」：单轮请求 → 模型输出 → composeEditedText 合成修改后文本 →
 * diffLines 推导 hunks → 用户在编辑区直接审阅（保留 / 撤销 / 重做）。
 * 超过行数上限（diffLines 返回 null）时不静默整段替换，而是进入 status:'oversize' 的显式确认态。
 *
 * 预留「真 Agent（工具调用）」接口：将来把 request 换成带 tools 的多轮回路、
 * 把 parse 换成解析 function_call 参数，edit / 审阅态 / 应用逻辑都不用动。
 *
 * 安全边界：不接触 IPC 与 API Key；网络请求通过注入的 `request` 发出（由 ai-panel 提供），
 * 写回文档通过注入的 `applyEdits` 走 app.js 的校验与撤销栈。
 */

import { $, el } from './util.js'
import { icons } from './icons.js'
import { diffLines } from './diff.js'
import {
  DEFAULT_REVIEW_LINES,
  applyHunks,
  composeEditedText,
  resolveReviewOutcome,
} from './ai-apply.js'
import { stripAnswerChatter, stripOuterFence } from './ai-commands.js'

/** 任一侧超过此行数不逐块对比（diffLines 返回 null → status:'oversize' 显式确认） */
const MAX_REVIEW_LINES = DEFAULT_REVIEW_LINES
/** 写回去向 → 审阅层作用域标签（e2e 依赖：replace=选中内容、document=全文） */
const REVIEW_SCOPE_LABELS = Object.freeze({
  replace: '选中内容',
  document: '全文',
  append: '追加到文末',
  insert: '插入到光标',
})
const EDIT_MODES = Object.freeze(['replace', 'insert', 'append', 'document'])
const CONTEXT_SCOPES = Object.freeze(['selection', 'document', 'none'])

/**
 * @param {{
 *   request: (input: { instruction: string, mode: 'replace'|'insert'|'append'|'document', contextScope: 'selection'|'document'|'none', text: string, contextText: string|null, path: string|null, target: object, redoOf?: string|null }) => Promise<{ ok: boolean, text?: string, status?: string, error?: { code?: string, message: string } }>,
 *   applyEdits: (payload: { mode: 'replace'|'document', text: string, target: object }) => { ok: boolean, reason?: string },
 *   undo: () => void,
 *   toast: { show?: Function },
 *   getSelection: () => { start: number|null, end: number|null, text: string },
 *   getDocument: () => { content: string, path: string|null, fileName?: string, hasDocument?: boolean },
 * }} deps
 */
export function createAiAgent(deps = {}) {
  const toast = {
    show(message, type = 'info', options) {
      if (typeof deps.toast?.show === 'function') deps.toast.show(message, type, options)
    },
  }

  /** 当前审阅态；同一时间只有一个 */
  let review = null
  let requestToken = 0
  const layer = $('#ai-review-layer')

  function isActive() {
    return Boolean(review)
  }

  /**
   * 发起一次编辑请求并进入审阅态。
   * @param {{ instruction: string, mode?: 'replace'|'insert'|'append'|'document', contextScope?: 'selection'|'document'|'none', redoOf?: string|null, onStart?: () => void }} intent
   * @returns {Promise<{ ok: boolean, reason?: string }>}
   */
  async function edit(intent = {}) {
    if (typeof deps.request !== 'function') return { ok: false, reason: 'AI 功能未就绪' }
    if (typeof deps.applyEdits !== 'function') return { ok: false, reason: '当前版本不支持写回文档' }
    const mode = EDIT_MODES.includes(intent.mode) ? intent.mode : 'replace'
    const contextScope = CONTEXT_SCOPES.includes(intent.contextScope) ? intent.contextScope : 'selection'
    // 调用方可在切换视图前传入文档 / 选区快照；优先级高于重新读取当前编辑器状态。
    // 这样「预览模式先切分栏」不会在切换后才读 textarea 旧选区，重做也复用发起时的目标。
    const doc = intent.document || deps.getDocument?.() || { content: '', path: null }
    const selection = intent.selection || deps.getSelection?.() || { start: null, end: null, text: '' }
    const content = String(doc.content || '')
    const selectionText = String(selection.text || '')
    const selectionStart = Number.isInteger(selection.start) ? selection.start : null
    const selectionEnd = Number.isInteger(selection.end) ? selection.end : null
    const hasSelection = selectionText.trim().length > 0
    const hasDocument =
      typeof doc.hasDocument === 'boolean' ? doc.hasDocument : Boolean(doc.fileName || doc.path || content)

    if (mode === 'replace') {
      if (!hasSelection) {
        toast.show('请先在编辑器中选中要替换的文字', 'info')
        return { ok: false, reason: '请先在编辑器中选中要替换的文字' }
      }
      // 选区必须带源码偏移；预览区选区经 preview-source-map 映射后也携带整数偏移
      if (selectionStart === null || selectionEnd === null) {
        toast.show('当前选区不支持替换，请在编辑器中选中文字后再试', 'info')
        return { ok: false, reason: '当前选区不支持替换' }
      }
    } else if (!hasDocument) {
      toast.show('请先打开或新建一个文档', 'info')
      return { ok: false, reason: '请先打开或新建一个文档' }
    }

    // 新请求替换旧审阅态
    discard({ silent: true })
    const token = ++requestToken
    // 原文：replace 以选区为原文；insert / append / document 以整篇文档为原文
    const original = mode === 'replace' ? selectionText : content
    const target =
      mode === 'replace'
        ? { start: selectionStart, end: selectionEnd, text: selectionText, path: doc.path || null }
        : { path: doc.path || null }
    // 插入位置：有选区时插到选区末尾；否则光标位置；预览区选区没有偏移时兜底到文末
    const caret = selectionEnd !== null
      ? selectionEnd
      : selectionStart !== null
        ? selectionStart
        : content.length
    let position = null
    if (mode === 'insert') {
      position = hasSelection && selectionEnd !== null ? selectionEnd : caret
    }
    // 随请求附带的上下文（由 contextScope 决定，与原文/去向解耦）：
    // document→整篇；selection→选区；none→不带
    const contextText =
      contextScope === 'document' ? content : contextScope === 'selection' ? selectionText : null

    review = {
      token,
      mode,
      contextScope,
      instruction: intent.instruction,
      redoOf: intent.redoOf || null,
      original,
      target,
      position,
      modified: '',
      hunks: [],
      selected: new Set(),
      status: 'loading',
      warning: '',
      // 重做时复用发起那一刻的文档 / 选区快照，不跟随视图切换后的旧 textarea 选区
      snapshot: {
        document: {
          content,
          path: doc.path || null,
          fileName: doc.fileName || '',
          hasDocument,
        },
        selection: {
          start: selectionStart,
          end: selectionEnd,
          text: selectionText,
        },
      },
    }
    render()
    intent.onStart?.()

    let result
    try {
      result = await deps.request({
        instruction: intent.instruction,
        mode,
        contextScope,
        text: original,
        contextText,
        path: doc.path || null,
        target,
        redoOf: intent.redoOf || null,
      })
    } catch (error) {
      result = { ok: false, error: { code: 'UNKNOWN', message: error?.message || '请求失败' } }
    }
    if (!review || review.token !== token) return { ok: false, reason: '已被新的请求替代' }
    if (!result || !result.ok) {
      const code = result?.error?.code
      const cancelled = code === 'CANCELLED' || result?.status === 'cancelled'
      const reason = result?.error?.message || (cancelled ? '已停止生成，未写回文档' : '请求失败')
      discard({ silent: true })
      toast.show(reason, cancelled ? 'info' : 'error')
      return { ok: false, reason }
    }

    // 剥壳：全文模式只剥整体围栏（保留首尾空行）；片段模式剥围栏与客套
    const reply = mode === 'document' ? stripOuterFence(result.text) : stripAnswerChatter(result.text)
    // 空回答（剥壳后只剩空白）不进入审阅态：不 toast 成功、不改文档
    const composed = composeEditedText({ mode, original, position: position ?? 0, reply })
    if (!composed.ok) {
      discard({ silent: true })
      toast.show(composed.error, 'error')
      return { ok: false, reason: composed.error }
    }
    review.modified = composed.modified

    // 超过行数上限时 diffLines 返回 null：进入 oversize 显式确认态，绝不静默整段替换
    const diff = diffLines(review.original, review.modified, { maxLines: MAX_REVIEW_LINES })
    const outcome = resolveReviewOutcome({
      mode,
      original: review.original,
      modified: review.modified,
      diff,
      maxLines: MAX_REVIEW_LINES,
    })
    review.hunks = diff ? diff.hunks : []
    review.selected = new Set(review.hunks.map((_, index) => index))
    review.warning = outcome.warning
    review.status = outcome.status
    render()
    if (review.status === 'empty') toast.show('没有检测到改动', 'info')
    return { ok: true }
  }

  /** 写回审阅结果（保留 / 直接替换共用）：replace 走选区替换，其余写回整篇文档 */
  function applyReviewResult(text, hunkCount, { direct = false } = {}) {
    if (!review) return
    const snapshot = review
    const applyMode = snapshot.mode === 'replace' ? 'replace' : 'document'
    // 先退出审阅态让 textarea 恢复可见 / 可聚焦：写回走 execCommand，需要焦点与撤销栈，
    // 元素处于 visibility:hidden 时 focus() 会失败并退化成 setRangeText（不进撤销栈）。
    // 写回失败时恢复审阅态，用户可以调整勾选后再试。
    discard({ silent: true })
    const result = deps.applyEdits({ mode: applyMode, text, target: snapshot.target })
    if (result?.ok) {
      const message = direct ? directReplaceToast(snapshot.mode) : `已应用 ${hunkCount} 处修改 · Ctrl+Z 可撤销`
      toast.show(message, 'success', {
        action: typeof deps.undo === 'function' ? { label: '撤销', onClick: () => deps.undo() } : undefined,
      })
      return
    }
    review = { ...snapshot, token: ++requestToken }
    render()
    toast.show(result?.reason || '写入文档失败', 'error')
  }

  function directReplaceToast(mode) {
    if (mode === 'replace') return '已直接替换选中内容 · Ctrl+Z 可撤销'
    if (mode === 'append') return '已直接追加到文末 · Ctrl+Z 可撤销'
    if (mode === 'insert') return '已直接插入到光标 · Ctrl+Z 可撤销'
    return '已直接替换整篇文档 · Ctrl+Z 可撤销'
  }

  /** 保留选中的修改：写回文档并退出审阅态 */
  function keep() {
    if (!review || review.status !== 'ready') return
    const hunks = review.hunks.filter((_, index) => review.selected.has(index))
    if (!hunks.length) {
      toast.show('没有选中任何修改', 'info')
      return
    }
    const finalText = applyHunks(review.original, hunks)
    applyReviewResult(finalText, hunks.length)
  }

  /** 长文降级态：用户明确点击「直接替换」才写回（不再逐块对比，Ctrl+Z 可撤销） */
  function replaceDirect() {
    if (!review || review.status !== 'oversize') return
    applyReviewResult(review.modified, 0, { direct: true })
  }

  /** 撤销：恢复原文，退出审阅态 */
  function discard({ silent = false } = {}) {
    if (!review) return
    review = null
    requestToken += 1
    render()
    if (!silent) toast.show('已撤销本次修改', 'info')
  }

  /** 重做：同一指令 + 同一去向 / 上下文作用域再请求一次 */
  function redo() {
    if (!review) return
    const { instruction, mode, contextScope, original, snapshot } = review
    void edit({
      instruction,
      mode,
      contextScope,
      redoOf: original,
      document: snapshot?.document,
      selection: snapshot?.selection,
    })
  }

  function toggleHunk(index) {
    if (!review || review.status !== 'ready') return
    if (review.selected.has(index)) review.selected.delete(index)
    else review.selected.add(index)
    render()
  }

  // -------------------------------------------------------------------------
  // 渲染：编辑区内的审阅层
  // -------------------------------------------------------------------------

  function render() {
    if (!layer) return
    const pane = $('#editor-pane')
    const editor = $('#editor')
    const liveEditorHost = $('#live-editor')
    if (!review) {
      layer.hidden = true
      layer.replaceChildren()
      delete layer.dataset.reviewStatus
      delete layer.dataset.reviewMode
      if (editor) editor.removeAttribute('data-locked')
      liveEditorHost?.removeAttribute('data-locked')
      pane?.removeAttribute('data-reviewing')
      document.getElementById('app')?.removeAttribute('data-ai-reviewing')
      return
    }
    layer.hidden = false
    layer.dataset.reviewStatus = review.status
    layer.dataset.reviewMode = review.mode
    if (editor) editor.setAttribute('data-locked', 'true')
    liveEditorHost?.setAttribute('data-locked', 'true')
    // 实时编辑器隐藏进审阅态时主动失焦，避免它继续接收键盘输入
    if (liveEditorHost) {
      const active = document.activeElement
      if (active instanceof Element && active.closest('#live-editor')) active.blur()
    }
    pane?.setAttribute('data-reviewing', 'true')
    document.getElementById('app')?.setAttribute('data-ai-reviewing', 'true')
    layer.replaceChildren()

    // ---- 状态条 ----
    const title =
      review.status === 'loading'
        ? '正在生成修改…'
        : review.status === 'empty'
          ? '没有检测到改动'
          : review.status === 'oversize'
            ? '文档过长，无法逐块对比'
            : `AI 建议修改 ${review.hunks.length} 处`
    const head = el('div', { className: 'ai-review-head' })
    head.append(
      el('span', { className: 'ai-review-icon', html: icons.ai, 'aria-hidden': 'true' }),
      el('span', { className: 'ai-review-title', text: title }),
      el('span', {
        className: 'ai-review-scope',
        dataset: { reviewMode: review.mode },
        text: REVIEW_SCOPE_LABELS[review.mode] || '选中内容',
      })
    )
    layer.append(head)

    if (review.warning) {
      layer.append(el('p', { className: 'ai-review-warning', dataset: { reviewWarning: '' }, text: review.warning }))
    }

    if (review.status === 'loading') {
      const skeleton = el('div', { className: 'ai-review-loading' })
      skeleton.append(el('span', { className: 'ai-stream-cursor', 'aria-hidden': 'true' }))
      layer.append(skeleton)
    } else if (review.status === 'ready') {
      const list = el('div', { className: 'ai-review-list' })
      review.hunks.forEach((hunk, index) => {
        const checked = review.selected.has(index)
        const block = el('section', {
          className: `ai-review-hunk${checked ? ' is-checked' : ''}`,
          dataset: { reviewHunk: String(index) },
        })
        const head2 = el('label', { className: 'ai-review-hunk-head' })
        const box = el('input', { type: 'checkbox', dataset: { reviewCheck: String(index) } })
        box.checked = checked
        box.addEventListener('change', () => toggleHunk(index))
        head2.append(
          box,
          el('span', { className: 'ai-review-hunk-title', text: `第 ${index + 1} 处` }),
          el('span', { className: 'ai-review-hunk-stat', text: `+${hunk.added} −${hunk.removed}` })
        )
        block.append(head2)
        const pre = el('pre', { className: 'ai-review-lines' })
        for (const line of hunk.lines) {
          const row = el('div', { className: `ai-review-line is-${line.type}` })
          row.append(
            el('span', {
              className: 'ai-review-no',
              text: line.type === 'add' ? String(line.newNo ?? '') : String(line.oldNo ?? ''),
            }),
            el('span', { className: 'ai-review-sign', text: line.type === 'add' ? '+' : line.type === 'remove' ? '−' : '' }),
            el('span', { className: 'ai-review-text', text: line.text })
          )
          pre.append(row)
        }
        block.append(pre)
        list.append(block)
      })
      layer.append(list)

      // ---- 悬浮操作条 ----
      const bar = el('div', { className: 'ai-review-bar', role: 'toolbar', 'aria-label': 'AI 修改操作' })
      const selectedCount = review.selected.size
      const keepBtn = el('button', {
        type: 'button',
        className: 'ai-btn ai-btn-primary',
        dataset: { reviewAction: 'keep' },
        text: selectedCount === review.hunks.length ? `保留全部 ${selectedCount} 处` : `保留选中的 ${selectedCount} 处`,
      })
      keepBtn.disabled = selectedCount === 0
      const discardBtn = el('button', { type: 'button', className: 'ai-btn ai-btn-ghost', dataset: { reviewAction: 'discard' }, text: '撤销' })
      const redoBtn = el('button', { type: 'button', className: 'ai-btn ai-btn-ghost', dataset: { reviewAction: 'redo' }, text: '重新生成' })
      bar.append(el('span', { className: 'ai-review-hint', text: 'Esc 撤销' }), redoBtn, discardBtn, keepBtn)
      layer.append(bar)
    } else if (review.status === 'oversize') {
      // 长文降级：不逐块对比，只有用户点「直接替换」才写回
      const bar = el('div', { className: 'ai-review-bar', role: 'toolbar', 'aria-label': 'AI 修改操作' })
      const redoBtn = el('button', { type: 'button', className: 'ai-btn ai-btn-ghost', dataset: { reviewAction: 'redo' }, text: '重新生成' })
      const discardBtn = el('button', { type: 'button', className: 'ai-btn ai-btn-ghost', dataset: { reviewAction: 'discard' }, text: '撤销' })
      const replaceBtn = el('button', {
        type: 'button',
        className: 'ai-btn ai-btn-primary',
        dataset: { reviewAction: 'replace' },
        text: '直接替换',
      })
      bar.append(el('span', { className: 'ai-review-hint', text: 'Esc 撤销' }), redoBtn, discardBtn, replaceBtn)
      layer.append(bar)
    } else if (review.status === 'empty') {
      const bar = el('div', { className: 'ai-review-bar', role: 'toolbar' })
      const discardBtn = el('button', { type: 'button', className: 'ai-btn ai-btn-ghost', dataset: { reviewAction: 'discard' }, text: '关闭' })
      const redoBtn = el('button', { type: 'button', className: 'ai-btn ai-btn-ghost', dataset: { reviewAction: 'redo' }, text: '重新生成' })
      bar.append(redoBtn, discardBtn)
      layer.append(bar)
    }
  }

  function onLayerClick(event) {
    const source = event.target instanceof Element ? event.target : null
    if (!source) return
    const action = source.closest('[data-review-action]')
    if (!action) return
    const kind = action.dataset.reviewAction
    if (kind === 'keep') keep()
    else if (kind === 'replace') replaceDirect()
    else if (kind === 'discard') discard()
    else if (kind === 'redo') redo()
  }

  function onKeydown(event) {
    if (!review) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      discard()
    }
  }

  layer?.addEventListener('click', onLayerClick)
  document.addEventListener('keydown', onKeydown, true)

  return {
    edit,
    keep,
    replaceDirect,
    discard,
    redo,
    isActive,
    get review() {
      return review
    },
  }
}

export { MAX_REVIEW_LINES, REVIEW_SCOPE_LABELS }
