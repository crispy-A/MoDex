/**
 * 编辑器增强模块。
 * 职责：textarea 内容读写、Tab 缩进、列表自动续写、Markdown 快捷包裹、
 * 光标行列与滚动比例同步。查找栏由 find-bar.js 统一服务两种编辑器。
 * 通过 ctx 与 app 层通信，不直接碰其它模块。
 */

import { $, clamp, hasImageItem, collectImageFiles } from './util.js'
import {
  clampIndex,
  planListEnterEdit,
  planTabEdit,
} from './editor-plans.js'

export { planListEnterEdit, planTabEdit } from './editor-plans.js'

export function initEditor(ctx = {}) {
  const textarea = $('#editor')
  if (!textarea) throw new Error('缺少 #editor 元素')

  let silent = false
  let syncing = false
  /** 设置页可调的 Tab 缩进宽度（2 / 4 空格；默认 2） */
  const tabSize = () => (Number(ctx.getTabSize?.()) === 4 ? 4 : 2)

  // -------------------------------------------------------------------------
  // 基础读写与光标
  // -------------------------------------------------------------------------

  function lineColumn() {
    const value = textarea.value
    const position = textarea.selectionStart
    const lineStart = value.lastIndexOf('\n', position - 1) + 1
    let line = 1
    for (let cursor = 0; cursor < lineStart; cursor += 1) {
      if (value.charCodeAt(cursor) === 10) line += 1
    }
    return { line, column: position - lineStart + 1 }
  }

  function notifyCursor() {
    const { line, column } = lineColumn()
    ctx.onCursorChange?.(line, column)
  }

  function emitInput() {
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  }

  function focusEditor() {
    try {
      textarea.focus({ preventScroll: true })
    } catch {
      textarea.focus()
    }
  }

  /** 在当前选区插入文本（优先 execCommand，保留原生撤销栈） */
  function insertTextAtSelection(text) {
    const start = textarea.selectionStart
    const end = textarea.selectionEnd
    let inserted = false
    try {
      if (typeof document.execCommand === 'function') {
        inserted = document.execCommand('insertText', false, text)
      }
    } catch (error) {
      console.warn('[MoDex] execCommand 插入失败，使用兜底方案', error)
    }
    if (!inserted) {
      textarea.setRangeText(text, start, end, 'end')
      emitInput()
    }
    updateCursorSoon()
  }

  /**
   * 可撤销的区间替换：把 [from, to) 替换为 text，并在写入后恢复期望选区 / 光标。
   * 走 execCommand('insertText') 保留原生撤销栈（Ctrl+Z 一次回退整次缩进 / 空列表项退出）；
   * 不可用或结果与预期不符（例如空字符串删除未生效）时回退 setRangeText + emitInput，保证内容正确。
   */
  function replaceRangeUndoable(from, to, text, selectionStart, selectionEnd) {
    const value = textarea.value
    const start = Math.max(0, Math.min(value.length, Number(from) || 0))
    const end = Math.max(start, Math.min(value.length, Number(to) || 0))
    const next = String(text ?? '')
    const expected = value.slice(0, start) + next + value.slice(end)
    focusEditor()
    textarea.setSelectionRange(start, end)
    let ok = false
    try {
      if (typeof document.execCommand === 'function') {
        ok = document.execCommand('insertText', false, next)
      }
    } catch (error) {
      console.warn('[MoDex] execCommand 替换失败，使用兜底方案', error)
    }
    // 以实际内容为准判断是否成功：不同 Chromium 版本对空字符串删除的返回值可能不一致，
    // 只要内容符合预期就保留原生撤销栈；内容不符（未执行 / 半成功）才回退。
    if (textarea.value !== expected) {
      if (!ok) console.warn('[MoDex] execCommand 未生效，使用兜底方案')
      // 兜底：先还原原值，再按 [start, end) 写入，避免 execCommand 半成功导致内容重复 / 错位
      textarea.value = value
      textarea.setRangeText(next, start, end, 'end')
      emitInput()
    }
    const clampSelection = (position) =>
      Math.max(0, Math.min(expected.length, Number(position) || 0))
    textarea.setSelectionRange(clampSelection(selectionStart), clampSelection(selectionEnd))
    updateCursorSoon()
  }

  function updateCursorSoon() {
    notifyCursor()
    requestAnimationFrame(notifyCursor)
  }

  // -------------------------------------------------------------------------
  // 快捷包裹
  // -------------------------------------------------------------------------

  function wrapSelection(prefix, suffix, placeholder) {
    const start = textarea.selectionStart
    const end = textarea.selectionEnd
    const selected = textarea.value.slice(start, end) || placeholder
    insertTextAtSelection(prefix + selected + suffix)
    const innerStart = start + prefix.length
    textarea.setSelectionRange(innerStart, innerStart + selected.length)
    updateCursorSoon()
  }

  function insertLink() {
    const start = textarea.selectionStart
    const end = textarea.selectionEnd
    const selected = textarea.value.slice(start, end) || '链接文字'
    const placeholder = 'url'
    insertTextAtSelection(`[${selected}](${placeholder})`)
    const urlStart = start + 1 + selected.length + 2
    textarea.setSelectionRange(urlStart, urlStart + placeholder.length)
    updateCursorSoon()
  }

  // -------------------------------------------------------------------------
  // Tab 缩进
  // -------------------------------------------------------------------------

  function handleTab(shiftKey) {
    const plan = planTabEdit(textarea.value, textarea.selectionStart, textarea.selectionEnd, {
      shiftKey,
      size: tabSize(),
    })
    if (!plan) return
    if (plan.kind === 'insert') {
      // 单行缩进：在光标 / 选区处插入空格，execCommand 保留撤销栈
      insertTextAtSelection(plan.text)
      return
    }
    replaceRangeUndoable(plan.from, plan.to, plan.text, plan.selectionStart, plan.selectionEnd)
  }

  // -------------------------------------------------------------------------
  // 列表自动续写
  // -------------------------------------------------------------------------

  function handleEnter(event) {
    const plan = planListEnterEdit(textarea.value, textarea.selectionStart, textarea.selectionEnd)
    if (!plan) return
    event.preventDefault()
    if (plan.kind === 'insert') {
      insertTextAtSelection(plan.text)
      return
    }
    replaceRangeUndoable(plan.from, plan.to, plan.text, plan.selectionStart, plan.selectionEnd)
  }

  // -------------------------------------------------------------------------
  // 滚动同步
  // -------------------------------------------------------------------------

  function getScrollRatio() {
    const max = textarea.scrollHeight - textarea.clientHeight
    return max > 0 ? textarea.scrollTop / max : 0
  }

  function setScrollRatio(ratio) {
    if (syncing) return
    syncing = true
    const max = textarea.scrollHeight - textarea.clientHeight
    if (max > 0) textarea.scrollTop = clamp(Number(ratio) || 0, 0, 1) * max
    // 连续两帧后再解除，确保程序滚动产生的事件被忽略
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        syncing = false
      })
    })
  }

  /** 应用「自动换行」设置：关闭时 textarea 横向滚动，不改变文件内容 */
  function applyWordWrap(enabled) {
    const on = enabled !== false
    textarea.setAttribute('wrap', on ? 'soft' : 'off')
  }

  // -------------------------------------------------------------------------
  // 事件绑定
  // -------------------------------------------------------------------------

  textarea.addEventListener('input', () => {
    if (silent) return
    ctx.onContentChange?.(textarea.value)
    notifyCursor()
  })

  textarea.addEventListener('keydown', (event) => {
    const mod = event.ctrlKey || event.metaKey
    if (mod && !event.altKey) {
      switch (event.key.toLowerCase()) {
        case 'b':
          event.preventDefault()
          wrapSelection('**', '**', '粗体文字')
          return
        case 'i':
          event.preventDefault()
          wrapSelection('*', '*', '斜体文字')
          return
        case 'k':
          event.preventDefault()
          insertLink()
          return
        case '`':
          event.preventDefault()
          wrapSelection('`', '`', '行内代码')
          return
        default:
          break
      }
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      handleTab(event.shiftKey)
      return
    }
    if (event.key === 'Enter') {
      handleEnter(event)
      return
    }
  })

  for (const type of ['keyup', 'mouseup', 'click', 'focus']) {
    textarea.addEventListener(type, notifyCursor)
  }

  textarea.addEventListener('scroll', () => {
    if (syncing) return
    ctx.onEditorScroll?.(getScrollRatio())
  })

  // -------------------------------------------------------------------------
  // 粘贴 / 拖入图片：拦截后交给 ctx.onImagesPasted（app 层负责落盘并插入引用）
  // -------------------------------------------------------------------------

  function handleImageTransfer(dataTransfer) {
    const images = collectImageFiles(dataTransfer)
    if (!images.length) return false
    if (typeof ctx.onImagesPasted !== 'function') return false
    ctx.onImagesPasted(images, getSelection())
    return true
  }

  textarea.addEventListener('paste', (event) => {
    if (!event.clipboardData) return
    // 只有剪贴板里确实有图片时才拦截；纯文本粘贴走原生行为
    if (handleImageTransfer(event.clipboardData)) event.preventDefault()
  })

  textarea.addEventListener('dragover', (event) => {
    if (!event.dataTransfer) return
    if (hasImageItem(event.dataTransfer)) {
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    }
  })

  textarea.addEventListener('drop', (event) => {
    if (!event.dataTransfer) return
    if (handleImageTransfer(event.dataTransfer)) {
      event.preventDefault()
      event.stopPropagation()
    }
  })

  // -------------------------------------------------------------------------
  // 对外控制器
  // -------------------------------------------------------------------------

  /** 当前选区 { start, end, text }；无选区时 start === end */
  function getSelection() {
    const start = textarea.selectionStart
    const end = textarea.selectionEnd
    return { start, end, text: start === end ? '' : textarea.value.slice(start, end) }
  }

  function scrollPositionIntoView(position) {
    const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 24
    const before = textarea.value.slice(0, Math.max(0, Number(position) || 0))
    const line = before.split('\n').length - 1
    const target = line * lineHeight - textarea.clientHeight / 2
    const max = Math.max(0, textarea.scrollHeight - textarea.clientHeight)
    textarea.scrollTop = clamp(target, 0, max)
  }

  /** 供共享查找栏定位匹配项：只改选区，不抢焦点 */
  function selectRange(start, end, { scroll = true } = {}) {
    const value = textarea.value
    const from = clampIndex(start, value.length)
    const to = Math.max(from, clampIndex(end, value.length))
    textarea.setSelectionRange(from, to)
    if (scroll) scrollPositionIntoView(from)
    notifyCursor()
  }

  function selectAll() {
    focusEditor()
    textarea.select()
    notifyCursor()
    return true
  }

  /**
   * 替换 [start, end) 范围的文本（供 AI 写回：插入到光标 / 替换选区）。
   * 走 execCommand('insertText') 保留原生撤销栈；失败时回退 setRangeText。
   * 替换后光标落在新文本末尾，选区清除。
   * @returns {{ ok: boolean, inserted: number }} inserted 为实际插入的字符数
   */
  function replaceRange(start, end, text) {
    const value = textarea.value
    const from = Math.max(0, Math.min(value.length, Number(start) || 0))
    const to = Math.max(from, Math.min(value.length, Number(end) || 0))
    const next = String(text ?? '')
    if (next.length === 0 && from === to) return { ok: true, inserted: 0 }
    textarea.focus({ preventScroll: true })
    textarea.setSelectionRange(from, to)
    let ok = false
    try {
      if (typeof document.execCommand === 'function') {
        ok = document.execCommand('insertText', false, next)
      }
    } catch (error) {
      console.warn('[MoDex] execCommand 写入失败，使用兜底方案', error)
    }
    if (!ok) {
      textarea.setRangeText(next, from, to, 'end')
      emitInput()
    }
    textarea.setSelectionRange(to + next.length, to + next.length)
    updateCursorSoon()
    return { ok: true, inserted: next.length }
  }

  /** 在文末追加文本（自动补一个换行分隔，若原文非空且未以换行结尾） */
  function appendToEnd(text) {
    const value = textarea.value
    const next = String(text ?? '')
    if (!next) return { ok: true, inserted: 0 }
    const prefix = value.length > 0 && !value.endsWith('\n') ? '\n\n' : value.length > 0 ? '\n' : ''
    const result = replaceRange(value.length, value.length, `${prefix}${next}`)
    return { ok: result.ok, inserted: result.inserted }
  }

  return {
    setContent(text) {
      silent = true
      textarea.value = String(text ?? '')
      textarea.setSelectionRange(0, 0)
      textarea.scrollTop = 0
      silent = false
      notifyCursor()
    },
    getContent: () => textarea.value,
    focus: focusEditor,
    getSelection,
    selectRange,
    selectAll,
    replaceRange,
    appendToEnd,
    /** 撤销上一次编辑（execCommand 路径写入的内容在原生撤销栈里） */
    undo: () => {
      textarea.focus({ preventScroll: true })
      try {
        return document.execCommand('undo')
      } catch {
        return false
      }
    },
    redo: () => {
      textarea.focus({ preventScroll: true })
      try {
        return document.execCommand('redo')
      } catch {
        return false
      }
    },
    setScrollRatio,
    getScrollRatio,
    applyWordWrap,
    getCursor: lineColumn,
  }
}
