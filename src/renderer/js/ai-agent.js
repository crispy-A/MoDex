/**
 * MoDex · AI 编辑 Agent（渲染层）
 *
 * 把「用户明确要求 AI 改文档」这件事收口为一个可替换的接口：
 *
 *   agent.edit({ instruction, scope, selection }) → 审阅态（review）
 *
 * 本期实现是「约定式 Agent」：单轮请求 → 模型输出完整新文 → diffLines 推导 hunks →
 * 用户在编辑区直接审阅（保留 / 撤销 / 重做）。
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
import { applyHunks, looksTruncated } from './ai-apply.js'
import { stripAnswerChatter, stripOuterFence } from './ai-commands.js'

/** 任一侧超过此行数不进审阅态（直接走整段替换并提示） */
const MAX_REVIEW_LINES = 5000
/** 审阅层每块显示的上下文行数 */
const REVIEW_CONTEXT = 3

/**
 * @param {{
 *   request: (input: { instruction: string, scope: 'selection'|'document', text: string, path: string|null, redoOf?: string|null }) => Promise<{ ok: boolean, text: string, error?: { message: string } }>,
 *   applyEdits: (payload: { mode: 'replace'|'document', text: string, target: object }) => { ok: boolean, reason?: string },
 *   undo: () => void,
 *   toast: { show?: Function },
 *   getSelection: () => { start: number, end: number, text: string },
 *   getDocument: () => { content: string, path: string|null },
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
   * @param {{ instruction: string, scope: 'selection'|'document', redoOf?: string|null, onStart?: () => void }} intent
   * @returns {Promise<{ ok: boolean, reason?: string }>}
   */
  async function edit(intent) {
    if (typeof deps.request !== 'function') return { ok: false, reason: 'AI 功能未就绪' }
    if (typeof deps.applyEdits !== 'function') return { ok: false, reason: '当前版本不支持写回文档' }
    const doc = deps.getDocument?.() || { content: '', path: null }
    const selection = deps.getSelection?.() || { start: 0, end: 0, text: '' }
    const scope = intent.scope === 'document' ? 'document' : 'selection'
    if (scope === 'selection' && !selection.text.trim()) {
      toast.show('请先在文档中选中文字', 'info')
      return { ok: false }
    }

    // 新请求替换旧审阅态
    discard({ silent: true })
    const token = ++requestToken
    const original = scope === 'document' ? String(doc.content || '') : String(selection.text || '')
    const target =
      scope === 'document'
        ? { path: doc.path || null }
        : { start: selection.start, end: selection.end, text: selection.text, path: doc.path || null }

    review = {
      token,
      scope,
      instruction: intent.instruction,
      redoOf: intent.redoOf || null,
      original,
      target,
      modified: '',
      hunks: [],
      selected: new Set(),
      status: 'loading',
      warning: '',
    }
    render()
    intent.onStart?.()

    const result = await deps.request({
      instruction: intent.instruction,
      scope,
      text: original,
      path: doc.path || null,
      redoOf: intent.redoOf || null,
    })
    if (!review || review.token !== token) return { ok: false, reason: '已被新的请求替代' }
    if (!result || !result.ok) {
      const reason = result?.error?.message || '请求失败'
      discard({ silent: true })
      toast.show(reason, 'error')
      return { ok: false, reason }
    }
    review.modified = scope === 'document' ? stripOuterFence(result.text) : stripAnswerChatter(result.text)
    const diff = diffLines(review.original, review.modified)
    if (!diff) {
      // 超过行数上限：不进审阅态，直接整体替换并提示（保持可用）；同样先退出审阅态再写回
      const fallbackText = review.modified
      discard({ silent: true })
      const applied = deps.applyEdits({ mode: scope === 'document' ? 'document' : 'replace', text: fallbackText, target })
      if (applied?.ok) toast.show('文档过长，未提供预览，已直接替换 · Ctrl+Z 可撤销', 'success')
      else toast.show(applied?.reason || '写入文档失败', 'error')
      return { ok: Boolean(applied?.ok) }
    }
    review.hunks = diff.hunks
    review.selected = new Set(diff.hunks.map((_, index) => index))
    review.warning = looksTruncated(review.original, review.modified)
      ? '模型返回的内容明显短于原文，可能省略了部分内容，请逐块确认。'
      : ''
    review.status = diff.hunks.length ? 'ready' : 'empty'
    render()
    if (review.status === 'empty') toast.show('没有检测到改动', 'info')
    return { ok: true }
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
    const mode = review.scope === 'document' ? 'document' : 'replace'
    const target = review.target
    // 先退出审阅态让 textarea 恢复可见 / 可聚焦：写回走 execCommand，需要焦点与撤销栈，
    // 元素处于 visibility:hidden 时 focus() 会失败并退化成 setRangeText（不进撤销栈）。
    // 写回失败时恢复审阅态，用户可以调整勾选后再试。
    const snapshot = review
    discard({ silent: true })
    const result = deps.applyEdits({ mode, text: finalText, target })
    if (result?.ok) {
      const count = hunks.length
      toast.show(`已应用 ${count} 处修改 · Ctrl+Z 可撤销`, 'success', {
        action: typeof deps.undo === 'function' ? { label: '撤销', onClick: () => deps.undo() } : undefined,
      })
    } else {
      review = { ...snapshot, token: ++requestToken }
      render()
      toast.show(result?.reason || '写入文档失败', 'error')
    }
  }

  /** 撤销：恢复原文，退出审阅态 */
  function discard({ silent = false } = {}) {
    if (!review) return
    review = null
    requestToken += 1
    render()
    if (!silent) toast.show('已撤销本次修改', 'info')
  }

  /** 重做：同一选区 + 同一指令再请求一次 */
  function redo() {
    if (!review) return
    const { instruction, scope, original } = review
    void edit({ instruction, scope, redoOf: original })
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
    if (!review) {
      layer.hidden = true
      layer.replaceChildren()
      if (editor) editor.removeAttribute('data-locked')
      pane?.removeAttribute('data-reviewing')
      document.getElementById('app')?.removeAttribute('data-ai-reviewing')
      return
    }
    layer.hidden = false
    if (editor) editor.setAttribute('data-locked', 'true')
    pane?.setAttribute('data-reviewing', 'true')
    document.getElementById('app')?.setAttribute('data-ai-reviewing', 'true')
    layer.replaceChildren()

    // ---- 状态条 ----
    const head = el('div', { className: 'ai-review-head' })
    head.append(
      el('span', { className: 'ai-review-icon', html: icons.ai, 'aria-hidden': 'true' }),
      el('span', {
        className: 'ai-review-title',
        text: review.status === 'loading' ? '正在生成修改…' : review.status === 'empty' ? '没有检测到改动' : `AI 建议修改 ${review.hunks.length} 处`,
      }),
      el('span', { className: 'ai-review-scope', text: review.scope === 'document' ? '全文' : '选中内容' })
    )
    layer.append(head)

    if (review.warning) {
      layer.append(el('p', { className: 'ai-review-warning', text: review.warning }))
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
    discard,
    redo,
    isActive,
    get review() {
      return review
    },
  }
}

export { MAX_REVIEW_LINES, REVIEW_CONTEXT }
