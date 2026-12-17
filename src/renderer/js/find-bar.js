/**
 * 共享查找栏。
 * textarea 编辑器与实时渲染编辑器共用同一套查找状态 / UI；通过回调读取当前文档与选区、
 * 选中匹配项，不直接依赖任何编辑器实现。
 */

import { $ } from './util.js'
import { collectMatches, clampIndex } from './editor-plans.js'

/**
 * @param {{
 *   getText: () => string,
 *   getSelection: () => { start: number, end: number, text: string },
 *   selectRange: (start: number, end: number, options?: { scroll?: boolean }) => void,
 *   focusEditor: () => void,
 * }} deps
 */
export function createFindBar(deps = {}) {
  const findbar = $('#findbar')
  const findInput = $('#find-input')
  const findCount = $('#find-count')
  const findPrev = findbar ? findbar.querySelector('[data-find="prev"]') : null
  const findNext = findbar ? findbar.querySelector('[data-find="next"]') : null
  const findClose = findbar ? findbar.querySelector('[data-find="close"]') : null
  const find = { matches: [], index: -1, query: '' }

  function updateCount() {
    if (!findCount) return
    const total = find.matches.length
    findCount.textContent = total > 0 && find.index >= 0 ? `${find.index + 1}/${total}` : `0/${total}`
  }

  function applySelection({ scroll = true } = {}) {
    const match = find.matches[find.index]
    if (!match) return
    deps.selectRange?.(match.start, match.end, { scroll })
    updateCount()
  }

  function refresh({ select = false } = {}) {
    if (!findbar || findbar.hidden) return
    find.query = findInput ? findInput.value : ''
    const text = String(deps.getText?.() ?? '')
    find.matches = collectMatches(text, find.query)
    if (find.matches.length === 0) {
      find.index = -1
    } else if (find.index < 0) {
      const selection = deps.getSelection?.() || { start: 0, end: 0 }
      const cursor = clampIndex(selection.start, text.length)
      const next = find.matches.findIndex((match) => match.start >= cursor)
      find.index = next >= 0 ? next : 0
    } else {
      find.index = Math.min(find.index, find.matches.length - 1)
    }
    updateCount()
    if (select) applySelection()
  }

  function step(delta) {
    refresh()
    if (find.matches.length === 0) return
    find.index = (find.index + delta + find.matches.length) % find.matches.length
    applySelection()
  }

  function open() {
    if (!findbar || !findInput) return
    const selection = deps.getSelection?.() || { start: 0, end: 0, text: '' }
    const hadSelection =
      selection.start !== selection.end && !String(selection.text || '').includes('\n')
    if (findbar.hidden) {
      findbar.hidden = false
      if (hadSelection) findInput.value = String(selection.text)
      else if (!findInput.value) findInput.value = ''
    }
    find.index = -1
    findInput.focus()
    findInput.select()
    refresh({ select: true })
  }

  function close() {
    if (!findbar) return
    findbar.hidden = true
    find.matches = []
    find.index = -1
    updateCount()
    deps.focusEditor?.()
  }

  function bind() {
    if (!findbar) return
    findInput?.addEventListener('input', () => {
      find.index = -1
      refresh({ select: true })
    })
    findInput?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        step(event.shiftKey ? -1 : 1)
      } else if (event.key === 'Escape') {
        event.preventDefault()
        close()
      }
    })
    findPrev?.addEventListener('click', () => step(-1))
    findNext?.addEventListener('click', () => step(1))
    findClose?.addEventListener('click', close)
    // 避免点击按钮时输入框失焦导致后续 Enter 失效
    for (const button of [findPrev, findNext, findClose]) {
      button?.addEventListener('pointerdown', (event) => event.preventDefault())
    }
    // 在查找栏之外（编辑器内）按 Esc 也关闭查找栏；设置页 / 菜单的 Esc 由各自层处理
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !isOpen()) return
      const target = event.target instanceof Element ? event.target : null
      if (!target?.closest('#findbar, #editor, #live-editor')) return
      event.preventDefault()
      close()
    })
  }

  function isOpen() {
    return Boolean(findbar && !findbar.hidden)
  }

  bind()

  return {
    open,
    close,
    isOpen,
    refresh,
    getInfo: () => ({ total: find.matches.length, index: find.index, query: find.query }),
  }
}
