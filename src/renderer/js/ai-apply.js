/**
 * MoDex · AI 回答写回文档（渲染层）
 *
 * 职责：把一条 AI 回答落地为文档修改，统一收口三条路径：
 * - applyAnswer(message, mode)：直接写回（替换选区 / 插入到光标 / 追加到文末）
 * - openDiffReview(...)：行级 diff 预览弹窗，按块勾选、可编辑后应用（见 §3.12）
 * - 两者最终都通过 deps.applyAiResult 走 app.js 的校验与原生撤销栈
 *
 * 本模块不接触 IPC / API Key；只依赖 DOM、diff.js 与注入的 applyAiResult / toast。
 */

import { $, el, clamp } from './util.js'
import { icons } from './icons.js'
import { diffLines } from './diff.js'
import { stripAnswerChatter, stripOuterFence } from './ai-commands.js'

/** 超过这个行数的文档不做 diff 预览（Myers 在此规模内毫秒级；更大退化为直接写回） */
const MAX_DIFF_LINES = 5000
/** 新增行数超过此值的 hunk 默认不勾选：模型大段重写时让用户逐块确认 */
const DEFAULT_CHECK_LIMIT = 40

function toastOf(toast) {
  return {
    show(message, type, options) {
      if (typeof toast?.show === 'function') toast.show(message, type, options)
      else if (type === 'error' && typeof toast?.error === 'function') toast.error(message)
      else if (typeof toast?.info === 'function') toast.info(message)
      else if (typeof toast?.success === 'function') toast.success(message)
    },
  }
}

/**
 * @param {{
 *   applyAiResult: (mode: 'insert'|'append'|'replace'|'document', text: string, target?: object) => { ok: boolean, reason?: string },
 *   toast: { show?: Function, error?: Function, info?: Function, success?: Function },
 *   getDocumentContent: () => string,
 *   undo?: () => void,
 * }} deps
 */
export function createAiApply(deps = {}) {
  const toast = toastOf(deps.toast)
  const canWrite = () => typeof deps.applyAiResult === 'function'

  /** 写回成功后的提示；有 undo 时带「撤销」按钮 */
  function notifyApplied(message) {
    const options = typeof deps.undo === 'function' ? { action: { label: '撤销', onClick: () => deps.undo() } } : undefined
    toast.show(message, 'success', options)
  }

  /** 剥掉围栏 / 客套后的正文；空则返回 '' 并提示 */
  function cleanedContent(message) {
    const text = stripAnswerChatter(message?.content || '')
    if (!text) toast.show('没有可写入的正文', 'info')
    return text
  }

  /**
   * 直接写回。replace 用消息上的选区快照；insert / append 由 app.js 取当前光标 / 文末。
   * @returns {{ ok: boolean, reason?: string }}
   */
  function applyAnswer(message, mode) {
    if (!message) return { ok: false }
    if (!canWrite()) {
      toast.show('当前版本不支持写回文档', 'error')
      return { ok: false }
    }
    const text = cleanedContent(message)
    if (!text) return { ok: false }
    const target = mode === 'replace' ? message.selectionTarget : null
    if (mode === 'replace' && !target) {
      toast.show('原文选区已不可用，请用「插入到光标」', 'info')
      return { ok: false }
    }
    const result = deps.applyAiResult(mode, text, target)
    if (result && result.ok) {
      const label = mode === 'replace' ? '已替换选区' : mode === 'append' ? '已追加到文末' : '已插入到光标处'
      notifyApplied(`${label} · Ctrl+Z 可撤销`)
      return { ok: true }
    }
    toast.show(result?.reason || '写入文档失败', 'error')
    return { ok: false, reason: result?.reason }
  }

  /**
   * 是否适合走 diff 预览：原文行数在上限内。
   * @returns {{ ok: boolean, reason?: string }}
   */
  function canReview(originalText) {
    const lines = String(originalText ?? '').split('\n').length
    if (lines > MAX_DIFF_LINES) return { ok: false, reason: `文档超过 ${MAX_DIFF_LINES} 行，不提供更改预览` }
    return { ok: true }
  }

  /**
   * 打开 diff 预览弹窗。
   * @param {{
   *   original: string, modified: string,
   *   mode: 'replace'|'document',
   *   target?: object,
   *   title?: string,
   *   onApplied?: (result: { ok: boolean, applied: number }) => void,
   * }} options
   * @returns {Promise<{ ok: boolean, applied: number, cancelled: boolean }>} 弹窗关闭后的结果
   */
  function openDiffReview(options) {
    return openReviewDialog({ ...options, deps, toast, canWrite, canReview, notifyApplied })
  }

  return { applyAnswer, openDiffReview, canReview }
}

// ---------------------------------------------------------------------------
// 弹窗（独立函数便于单测时注入 DOM 之外的依赖）
// ---------------------------------------------------------------------------

function countLines(text) {
  const value = String(text ?? '')
  if (!value) return 0
  return value.split('\n').length
}

function pluralChanges(count) {
  return `${count} 处`
}

/** 把 hunk 应用到原文副本：按 oldStart/oldEnd 替换为 hunk 的新文本（用户编辑后的） */
function applyHunks(original, hunks) {
  const lines = original.split('\n')
  // 从后往前应用，避免前面的替换改变后面的行号
  const sorted = [...hunks].sort((a, b) => b.oldStart - a.oldStart)
  for (const hunk of sorted) {
    const replacement = hunk.newText.length ? hunk.newText.split('\n') : []
    lines.splice(hunk.oldStart, hunk.oldEnd - hunk.oldStart, ...replacement)
  }
  return lines.join('\n')
}

/** 模型偷懒的迹象：新文远短于原文且出现省略模式 */
function looksTruncated(original, modified) {
  if (modified.length >= original.length * 0.5) return false
  return /(\.\.\.|…{2,}|（其余|其余不变|以下省略)/.test(modified)
}

function openReviewDialog({ original, modified, mode, target, title, onApplied, deps, toast, canWrite, canReview, notifyApplied }) {
  return new Promise((resolve) => {
    const source = String(original ?? '')
    // document 模式：回答就是完整新文，首尾空白属于内容，只剥 ``` 围栏不 trim；
    // 选区 / 插入模式：模型常加客套首尾，按原逻辑剥干净
    const next = mode === 'document' ? stripOuterFence(String(modified ?? '')) : stripAnswerChatter(String(modified ?? ''))
    if (!next.trim()) {
      toast.show('没有可预览的正文', 'info')
      resolve({ ok: false, applied: 0, cancelled: true })
      return
    }
    const gate = canReview(source)
    if (!gate.ok) {
      toast.show(gate.reason, 'info')
      resolve({ ok: false, applied: 0, cancelled: true })
      return
    }
    const diff = diffLines(source, next)
    if (!diff || !diff.hunks.length) {
      toast.show('没有检测到改动', 'info')
      resolve({ ok: false, applied: 0, cancelled: true })
      return
    }

    // ---- DOM ----
    const backdrop = el('div', { className: 'ai-modal-backdrop', dataset: { aiDiff: '' } })
    const modal = el('div', { className: 'ai-modal ai-diff-modal', role: 'dialog', 'aria-modal': 'true' })
    const head = el('header', { className: 'ai-modal-head' })
    const headText = el('div')
    headText.append(
      el('h2', { text: title || '应用更改' }),
      el('p', {
        text: `将修改 ${pluralChanges(diff.hunks.length)}（+${diff.stats.added} −${diff.stats.removed} 行）。勾选要应用的修改，可点「编辑」调整后再写入。`,
      })
    )
    const closeBtn = el('button', { type: 'button', className: 'ai-icon-btn', title: '关闭', 'aria-label': '关闭' })
    closeBtn.innerHTML = icons.close
    head.append(headText, closeBtn)

    const body = el('div', { className: 'ai-diff-body' })
    const warning = looksTruncated(source, next)
      ? el('p', {
          className: 'ai-diff-warning',
          text: '模型返回的内容明显短于原文，可能省略了部分内容。请逐块确认，未勾选的修改不会写入。',
        })
      : null
    if (warning) body.append(warning)

    const state = diff.hunks.map((hunk) => ({
      hunk,
      checked: hunk.newLines <= DEFAULT_CHECK_LIMIT,
      newText: hunk.newText,
      editing: false,
    }))

    const list = el('div', { className: 'ai-diff-list' })
    body.append(list)

    const foot = el('footer', { className: 'ai-modal-foot' })
    const summary = el('span', { className: 'ai-diff-summary' })
    const spacer = el('span', { className: 'ai-foot-spacer' })
    const cancelBtn = el('button', { type: 'button', className: 'ai-btn ai-btn-ghost', text: '取消' })
    const applyBtn = el('button', { type: 'button', className: 'ai-btn ai-btn-primary' })
    foot.append(summary, spacer, cancelBtn, applyBtn)
    modal.append(head, body, foot)
    backdrop.append(modal)

    function close(result) {
      backdrop.remove()
      document.removeEventListener('keydown', onKeydown, true)
      resolve(result)
    }

    function onKeydown(event) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close({ ok: false, applied: 0, cancelled: true })
    }

    function selected() {
      return state.filter((item) => item.checked)
    }

    function refreshFoot() {
      const chosen = selected()
      const added = chosen.reduce((sum, item) => sum + item.hunk.added, 0)
      const removed = chosen.reduce((sum, item) => sum + item.hunk.removed, 0)
      summary.textContent = chosen.length
        ? `已选 ${chosen.length} / ${diff.hunks.length} 处（+${added} −${removed} 行）`
        : '未选择任何修改'
      applyBtn.textContent = chosen.length ? `应用选中的 ${chosen.length} 处` : '应用选中的修改'
      applyBtn.disabled = !chosen.length
    }

    function renderList() {
      list.replaceChildren()
      state.forEach((item, index) => {
        const hunk = item.hunk
        const block = el('section', {
          className: `ai-diff-hunk${item.checked ? ' is-checked' : ''}`,
          dataset: { diffHunk: String(index) },
        })
        const header = el('label', { className: 'ai-diff-hunk-head' })
        const checkbox = el('input', { type: 'checkbox', dataset: { diffCheck: String(index) } })
        checkbox.checked = item.checked
        checkbox.addEventListener('change', () => {
          item.checked = checkbox.checked
          block.classList.toggle('is-checked', item.checked)
          refreshFoot()
        })
        const label = el('span', { className: 'ai-diff-hunk-title', text: `第 ${index + 1} 处` })
        const stat = el('span', {
          className: 'ai-diff-hunk-stat',
          text: `+${hunk.added} −${hunk.removed}${hunk.newLines > DEFAULT_CHECK_LIMIT ? ' · 较大，默认未勾选' : ''}`,
        })
        header.append(checkbox, label, stat)
        block.append(header)

        const pre = el('pre', { className: 'ai-diff-lines' })
        for (const line of hunk.lines) {
          const row = el('div', { className: `ai-diff-line is-${line.type}` })
          row.append(
            el('span', { className: 'ai-diff-no', text: line.type === 'add' ? String(line.newNo ?? '') : line.type === 'remove' ? String(line.oldNo ?? '') : '' }),
            el('span', { className: 'ai-diff-sign', text: line.type === 'add' ? '+' : line.type === 'remove' ? '−' : '' }),
            el('span', { className: 'ai-diff-text', text: line.text })
          )
          pre.append(row)
        }
        block.append(pre)

        const editBtn = el('button', { type: 'button', className: 'ai-btn ai-btn-ghost ai-diff-edit', text: '编辑此块' })
        block.append(editBtn)

        /** 进入编辑态：hunk 的新文本放进 textarea；保存则更新 item.newText */
        editBtn.addEventListener('click', () => {
          const existing = block.querySelector('.ai-diff-editor')
          if (existing) {
            existing.remove()
            editBtn.textContent = '编辑此块'
            return
          }
          const editor = el('div', { className: 'ai-diff-editor' })
          const textarea = el('textarea', { rows: String(clamp(item.newText.split('\n').length + 1, 3, 14)), spellcheck: 'false' })
          textarea.value = item.newText
          const save = el('button', { type: 'button', className: 'ai-btn ai-btn-primary', text: '保存修改' })
          const cancelEdit = el('button', { type: 'button', className: 'ai-btn ai-btn-ghost', text: '放弃' })
          save.addEventListener('click', () => {
            item.newText = textarea.value
            editor.remove()
            editBtn.textContent = '编辑此块（已修改）'
            block.classList.add('is-edited')
          })
          cancelEdit.addEventListener('click', () => {
            editor.remove()
            editBtn.textContent = '编辑此块'
          })
          editor.append(textarea, el('div', { className: 'ai-diff-editor-actions' }, [cancelEdit, save]))
          editBtn.before(editor)
          textarea.focus()
          editBtn.textContent = '收起编辑'
        })

        list.append(block)
      })
      refreshFoot()
    }

    cancelBtn.addEventListener('click', () => close({ ok: false, applied: 0, cancelled: true }))
    closeBtn.addEventListener('click', () => close({ ok: false, applied: 0, cancelled: true }))
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) close({ ok: false, applied: 0, cancelled: true })
    })
    applyBtn.addEventListener('click', () => {
      const chosen = selected()
      if (!chosen.length) return
      const hunks = chosen.map((item) => ({
        oldStart: item.hunk.oldStart,
        oldEnd: item.hunk.oldEnd,
        newText: item.newText,
      }))
      const finalText = applyHunks(source, hunks)
      if (finalText === source) {
        toast.show('所选修改与原文相同，未写入', 'info')
        close({ ok: false, applied: 0, cancelled: true })
        return
      }
      const result = deps.applyAiResult(mode, finalText, target)
      if (result && result.ok) {
        notifyApplied(`已应用 ${chosen.length} 处修改 · Ctrl+Z 可撤销`)
        onApplied?.({ ok: true, applied: chosen.length })
        close({ ok: true, applied: chosen.length, cancelled: false })
      } else {
        toast.show(result?.reason || '写入文档失败', 'error')
      }
    })

    document.body.append(backdrop)
    document.addEventListener('keydown', onKeydown, true)
    renderList()
    const first = backdrop.querySelector('input[type="checkbox"]:checked')
    if (first) first.focus()
  })
}

export { applyHunks, looksTruncated, MAX_DIFF_LINES, DEFAULT_CHECK_LIMIT }
