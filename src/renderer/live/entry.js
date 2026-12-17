/**
 * MoDex 实时渲染编辑器（CodeMirror 6）。
 *
 * 设计要点：
 * - 源码（state.doc）是唯一事实源；块渲染只通过 View 层装饰实现，不改文档内容。
 * - 光标 / 选区所在的块保留 Markdown 源码；其余块用 markdown-it 生成的 HTML Widget 渲染。
 * - 块渲染依赖全文档 token 流（引用式链接等跨块语义由调用方通过 markdown 适配器提供）。
 * - 本文件由 scripts/build-live.mjs 打包为 src/renderer/vendor/live-editor.bundle.js；
 *   运行时不需要 node_modules 或构建步骤。
 */

import { EditorState, StateEffect, StateField, Compartment } from '@codemirror/state'
import { EditorView, keymap, WidgetType, Decoration, drawSelection } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, redo, selectAll, undo } from '@codemirror/commands'
import { activeBlockIndexes, buildLiveBlocks } from './blocks.js'
import { planListEnterEdit, planTabEdit } from '../js/editor-plans.js'

/**
 * @param {{
 *   parent: HTMLElement,
 *   initialContent?: string,
 *   markdown: {
 *     parse: (source: string) => { tokens: Array, env: object },
 *     renderTokens: (tokens: Array, env: object) => string,
 *   },
 *   processHtml?: (container: HTMLElement) => void,
 *   collectImageFiles?: (dataTransfer: DataTransfer) => File[],
 *   hasImageItem?: (dataTransfer: DataTransfer) => boolean,
 *   getTabSize?: () => number,
 *   getWordWrap?: () => boolean,
 *   onContentChange?: (text: string) => void,
 *   onCursorChange?: (line: number, column: number) => void,
 *   onImagesPasted?: (images: File[], target: { start: number, end: number }) => void,
 *   onScroll?: () => void,
 *   onEscape?: () => boolean | void,
 * }} options
 */
export function createLiveEditor(options = {}) {
  const parent = options.parent
  if (!parent) throw new Error('缺少实时编辑器容器')
  const markdown = options.markdown || {}
  const processHtml = typeof options.processHtml === 'function' ? options.processHtml : () => {}

  const refreshEffect = StateEffect.define()
  const wrapCompartment = new Compartment()
  let wrapEnabled = options.getWordWrap?.() !== false
  let suppressChange = false
  let epoch = 0
  /** @type {EditorView|null} */
  let view = null

  function parseDocument(text) {
    try {
      const parsed = typeof markdown.parse === 'function' ? markdown.parse(text) : { tokens: [], env: {} }
      const tokens = Array.isArray(parsed?.tokens) ? parsed.tokens : []
      const env = parsed?.env || {}
      return { blocks: buildLiveBlocks(text, tokens), env }
    } catch (error) {
      // 解析失败时退回纯源码编辑：不显示 Widget，不阻断输入与保存
      console.error('[MoDex] 实时渲染解析失败', error)
      return { blocks: [], env: {} }
    }
  }

  function renderBlockHtml(block, env) {
    if (typeof markdown.renderTokens !== 'function') return ''
    return String(markdown.renderTokens(block.tokens, env) ?? '')
  }

  class LiveBlockWidget extends WidgetType {
    constructor(block, env, widgetEpoch, onActivate) {
      super()
      this.block = block
      this.env = env
      this.widgetEpoch = widgetEpoch
      this.onActivate = onActivate
      this.html = null
    }

    eq(other) {
      return (
        other instanceof LiveBlockWidget &&
        other.block === this.block &&
        other.env === this.env &&
        other.widgetEpoch === this.widgetEpoch
      )
    }

    toDOM(editorView) {
      const wrap = document.createElement('div')
      wrap.className = 'live-block markdown-body'
      wrap.dataset.liveBlock = String(this.block.startLine)
      try {
        if (this.html === null) this.html = renderBlockHtml(this.block, this.env)
        // 只接受 markdown-it 输出（html:false），与预览同一安全边界
        wrap.innerHTML = this.html
      } catch (error) {
        console.error('[MoDex] 实时块渲染失败', error)
        wrap.textContent = editorView.state.sliceDoc(this.block.from, this.block.to)
      }
      try {
        processHtml(wrap)
      } catch (error) {
        console.warn('[MoDex] 实时块图片处理失败', error)
      }
      // 点击已渲染块：回到源码编辑（选区定位到该块开头，左侧/右侧其他块保持渲染）
      wrap.addEventListener('mousedown', (event) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.stopPropagation()
        this.onActivate(editorView, this.block.contentFrom)
      })
      wrap.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
      })
      return wrap
    }

    ignoreEvent() {
      // 事件由上面的块自身处理；避免 CM6 再把点击映射成文档选区后重复处理
      return true
    }
  }

  function activateBlock(editorView, position) {
    const pos = Math.max(0, Math.min(editorView.state.doc.length, Number(position) || 0))
    editorView.dispatch({ selection: { anchor: pos }, scrollIntoView: true })
    editorView.focus()
  }

  function buildDecorations(state, blocks, env, widgetEpoch) {
    const ranges = state.selection.ranges.map((range) => ({ from: range.from, to: range.to }))
    const active = activeBlockIndexes(blocks, ranges)
    const decorations = []
    for (let index = 0; index < blocks.length; index += 1) {
      if (active.has(index)) continue
      const block = blocks[index]
      if (!block || block.to <= block.from) continue
      decorations.push(
        Decoration.replace({
          widget: new LiveBlockWidget(block, env, widgetEpoch, activateBlock),
          block: true,
        }).range(block.from, block.to)
      )
    }
    return Decoration.set(decorations, true)
  }

  const liveBlocksField = StateField.define({
    create(state) {
      const text = state.doc.toString()
      const parsed = parseDocument(text)
      return {
        blocks: parsed.blocks,
        env: parsed.env,
        epoch: 0,
        decorations: buildDecorations(state, parsed.blocks, parsed.env, 0),
      }
    },
    update(value, transaction) {
      const refresh = transaction.effects.find((effect) => effect.is(refreshEffect))
      if (transaction.docChanged || refresh) {
        const nextEpoch = refresh ? refresh.value : value.epoch
        const parsed = parseDocument(transaction.state.doc.toString())
        return {
          blocks: parsed.blocks,
          env: parsed.env,
          epoch: nextEpoch,
          decorations: buildDecorations(transaction.state, parsed.blocks, parsed.env, nextEpoch),
        }
      }
      if (transaction.selection) {
        return {
          ...value,
          decorations: buildDecorations(transaction.state, value.blocks, value.env, value.epoch),
        }
      }
      return value
    },
    provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
  })

  function notifyCursor(state = view?.state) {
    if (!state) return
    const head = state.selection.main.head
    const line = state.doc.lineAt(head)
    options.onCursorChange?.(line.number, head - line.from + 1)
  }

  function setSelection(from, to, { scroll = false } = {}) {
    if (!view) return
    const max = view.state.doc.length
    const start = Math.max(0, Math.min(max, Number(from) || 0))
    const end = Math.max(start, Math.min(max, Number(to) || 0))
    const effects = []
    if (scroll) effects.push(EditorView.scrollIntoView(start, { y: 'center' }))
    view.dispatch({
      selection: { anchor: start, head: end },
      effects,
      scrollIntoView: Boolean(scroll),
    })
  }

  function wrapSelection(prefix, suffix, placeholder) {
    if (!view) return true
    const selection = view.state.selection.main
    const selected = view.state.sliceDoc(selection.from, selection.to) || placeholder
    const insert = `${prefix}${selected}${suffix}`
    const innerStart = selection.from + prefix.length
    view.dispatch({
      changes: { from: selection.from, to: selection.to, insert },
      selection: { anchor: innerStart, head: innerStart + selected.length },
      scrollIntoView: true,
      userEvent: 'input',
    })
    return true
  }

  function insertLink() {
    if (!view) return true
    const selection = view.state.selection.main
    const selected = view.state.sliceDoc(selection.from, selection.to) || '链接文字'
    const placeholder = 'url'
    const insert = `[${selected}](${placeholder})`
    const urlStart = selection.from + 1 + selected.length + 2
    view.dispatch({
      changes: { from: selection.from, to: selection.to, insert },
      selection: { anchor: urlStart, head: urlStart + placeholder.length },
      scrollIntoView: true,
      userEvent: 'input',
    })
    return true
  }

  function handleTab(shiftKey = false) {
    if (!view) return true
    const selection = view.state.selection.main
    const size = Number(options.getTabSize?.()) === 4 ? 4 : 2
    const plan = planTabEdit(view.state.doc.toString(), selection.from, selection.to, { shiftKey, size })
    if (!plan) return true
    if (plan.kind === 'insert') {
      view.dispatch({
        changes: { from: selection.from, to: selection.to, insert: plan.text },
        selection: { anchor: selection.from + plan.text.length },
        scrollIntoView: true,
        userEvent: 'input.indent',
      })
      return true
    }
    view.dispatch({
      changes: { from: plan.from, to: plan.to, insert: plan.text },
      selection: { anchor: plan.selectionStart, head: plan.selectionEnd },
      scrollIntoView: true,
      userEvent: 'input.indent',
    })
    return true
  }

  function handleEnter() {
    if (!view) return false
    const selection = view.state.selection.main
    const plan = planListEnterEdit(view.state.doc.toString(), selection.from, selection.to)
    if (!plan) return false
    if (plan.kind === 'insert') {
      view.dispatch({
        changes: { from: selection.from, to: selection.to, insert: plan.text },
        selection: { anchor: selection.from + plan.text.length },
        scrollIntoView: true,
        userEvent: 'input',
      })
      return true
    }
    view.dispatch({
      changes: { from: plan.from, to: plan.to, insert: plan.text },
      selection: { anchor: plan.selectionStart, head: plan.selectionEnd },
      scrollIntoView: true,
      userEvent: 'input',
    })
    return true
  }

  const keymapBindings = [
    { key: 'Tab', run: () => handleTab(false) },
    { key: 'Shift-Tab', run: () => handleTab(true) },
    { key: 'Enter', run: () => handleEnter() },
    { key: 'Mod-b', run: () => wrapSelection('**', '**', '粗体文字'), preventDefault: true },
    { key: 'Mod-i', run: () => wrapSelection('*', '*', '斜体文字'), preventDefault: true },
    { key: 'Mod-k', run: () => insertLink(), preventDefault: true },
    { key: 'Mod-`', run: () => wrapSelection('`', '`', '行内代码'), preventDefault: true },
    { key: 'Mod-a', run: selectAll, preventDefault: true },
    { key: 'Mod-z', run: undo, preventDefault: true },
    { key: 'Mod-y', run: redo, preventDefault: true },
    { key: 'Mod-Shift-z', run: redo, preventDefault: true },
    ...defaultKeymap,
    ...historyKeymap,
  ]

  const staticExtensions = [
    history(),
    drawSelection(),
    liveBlocksField,
    keymap.of(keymapBindings),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && !suppressChange) {
        options.onContentChange?.(update.state.doc.toString())
      }
      if ((update.docChanged || update.selectionSet) && !suppressChange) {
        notifyCursor(update.state)
      }
    }),
    EditorView.domEventHandlers({
      paste(event, editorView) {
        const files = options.collectImageFiles?.(event.clipboardData) || []
        if (!files.length || typeof options.onImagesPasted !== 'function') return false
        event.preventDefault()
        const selection = editorView.state.selection.main
        options.onImagesPasted(files, { start: selection.from, end: selection.to })
        return true
      },
      dragover(event) {
        if (!options.hasImageItem?.(event.dataTransfer)) return false
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
        return true
      },
      drop(event, editorView) {
        const files = options.collectImageFiles?.(event.dataTransfer) || []
        if (!files.length || typeof options.onImagesPasted !== 'function') return false
        event.preventDefault()
        event.stopPropagation()
        const selection = editorView.state.selection.main
        options.onImagesPasted(files, { start: selection.from, end: selection.to })
        return true
      },
    }),
    EditorView.contentAttributes.of({
      'aria-label': 'Markdown 实时渲染编辑器',
      spellcheck: 'false',
      autocapitalize: 'off',
      autocorrect: 'off',
    }),
  ]

  function stateExtensions() {
    return [
      ...staticExtensions,
      wrapCompartment.of(wrapEnabled ? EditorView.lineWrapping : []),
    ]
  }

  view = new EditorView({
    state: EditorState.create({
      doc: String(options.initialContent ?? ''),
      extensions: stateExtensions(),
    }),
    parent,
  })

  view.scrollDOM.addEventListener('scroll', () => options.onScroll?.())

  function getSelection() {
    if (!view) return { start: 0, end: 0, text: '' }
    const selection = view.state.selection.main
    return {
      start: selection.from,
      end: selection.to,
      text: selection.empty ? '' : view.state.sliceDoc(selection.from, selection.to),
    }
  }

  function setContent(text) {
    if (!view) return
    suppressChange = true
    try {
      view.setState(
        EditorState.create({
          doc: String(text ?? ''),
          extensions: stateExtensions(),
        })
      )
      view.scrollDOM.scrollTop = 0
    } finally {
      suppressChange = false
    }
    notifyCursor()
  }

  function replaceRange(start, end, text) {
    if (!view) return { ok: false, inserted: 0 }
    const valueLength = view.state.doc.length
    const from = Math.max(0, Math.min(valueLength, Number(start) || 0))
    const to = Math.max(from, Math.min(valueLength, Number(end) || 0))
    const next = String(text ?? '')
    if (next.length === 0 && from === to) return { ok: true, inserted: 0 }
    view.dispatch({
      changes: { from, to, insert: next },
      selection: { anchor: from + next.length },
      scrollIntoView: true,
      userEvent: 'input',
    })
    view.focus()
    return { ok: true, inserted: next.length }
  }

  function appendToEnd(text) {
    if (!view) return { ok: false, inserted: 0 }
    const value = view.state.doc.toString()
    const next = String(text ?? '')
    if (!next) return { ok: true, inserted: 0 }
    const prefix = value.length > 0 && !value.endsWith('\n') ? '\n\n' : value.length > 0 ? '\n' : ''
    return replaceRange(value.length, value.length, `${prefix}${next}`)
  }

  function applyWordWrap(enabled) {
    wrapEnabled = enabled !== false
    if (!view) return
    view.dispatch({
      effects: wrapCompartment.reconfigure(wrapEnabled ? EditorView.lineWrapping : []),
    })
  }

  function getSelectionRect() {
    if (!view) return null
    const selection = view.state.selection.main
    if (selection.empty) return null
    const pos = Math.max(0, selection.to - 1)
    try {
      const coords = view.coordsAtPos(pos)
      if (!coords) return null
      return {
        left: coords.left,
        right: coords.right,
        top: coords.top,
        bottom: coords.bottom,
        width: coords.right - coords.left,
      }
    } catch {
      return null
    }
  }

  function refresh() {
    if (!view) return
    epoch += 1
    view.dispatch({ effects: refreshEffect.of(epoch) })
  }

  return {
    setContent,
    getContent: () => (view ? view.state.doc.toString() : ''),
    focus: () => view?.focus(),
    getSelection,
    selectRange: (start, end, options2 = {}) => setSelection(start, end, options2),
    replaceRange,
    appendToEnd,
    undo: () => {
      if (!view) return false
      view.focus()
      return undo(view)
    },
    redo: () => {
      if (!view) return false
      view.focus()
      return redo(view)
    },
    selectAll: () => {
      if (!view) return false
      view.focus()
      return selectAll(view)
    },
    getSelectionRect,
    getCursor: () => {
      if (!view) return { line: 1, column: 1 }
      const head = view.state.selection.main.head
      const line = view.state.doc.lineAt(head)
      return { line: line.number, column: head - line.from + 1 }
    },
    getScrollRatio: () => {
      if (!view) return 0
      const scroller = view.scrollDOM
      const max = scroller.scrollHeight - scroller.clientHeight
      return max > 0 ? scroller.scrollTop / max : 0
    },
    setScrollRatio: (ratio) => {
      if (!view) return
      const scroller = view.scrollDOM
      const max = scroller.scrollHeight - scroller.clientHeight
      if (max > 0) scroller.scrollTop = Math.max(0, Math.min(1, Number(ratio) || 0)) * max
    },
    applyWordWrap,
    refresh,
    requestMeasure: () => view?.requestMeasure(),
    destroy: () => view?.destroy(),
  }
}
