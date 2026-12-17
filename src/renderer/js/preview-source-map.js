/**
 * 预览 DOM ↔ Markdown 源码偏移映射。
 *
 * 渲染阶段：
 * - 每个顶层块元素写入 data-src-start / data-src-end（markdown-it token.map 换算的字符偏移）；
 * - 行内 text / code_inline token 的精确源码片段写入 token.meta，由 markdown.js 的渲染规则
 *   输出为带 data-src-start/end 的 span；
 * - 代码块（fence / code_block，含列表 / 引用内嵌套）按行切成带源码偏移的 span。
 *
 * 选区阶段：预览区 DOM Range 的端点若落在映射 span 内，按 span 源码起点 + 文本偏移得到源码偏移；
 * 端点落在元素边界 / 空白文本节点时回退到选区覆盖的首尾映射 span。无法映射时返回 null，
 * 由 app / AI 面板明确拒绝，而不是猜测旧编辑器选区。
 */

import { buildLineStarts, buildLiveBlocks, lineContentEnd } from '../live/blocks.js'

/** 写入 token.meta（保留已有 meta 字段） */
function setTokenSource(token, start, end) {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) return
  token.meta = {
    ...(token.meta && typeof token.meta === 'object' ? token.meta : {}),
    srcStart: start,
    srcEnd: end,
  }
}

/**
 * 查找 content 在 [from, limit) 中的精确源码片段。
 * 只接受与渲染文本字节一致（含 Markdown 标记之外）的片段，避免把转义 / 实体源码误当等长文本。
 */
function findExactSourceSpan(source, content, from, limit) {
  if (!content) return null
  const at = source.indexOf(content, from)
  if (at < 0 || at + content.length > limit) return null
  return { start: at, end: at + content.length }
}

function annotateInlineChildren(children, state) {
  if (!Array.isArray(children)) return
  for (const token of children) {
    if (!token) continue
    if (token.type === 'text' || token.type === 'code_inline') {
      const content = String(token.content ?? '')
      const span = findExactSourceSpan(state.source, content, state.cursor, state.limit)
      if (span) {
        setTokenSource(token, span.start, span.end)
        state.cursor = span.end
      }
    }
    if (Array.isArray(token.children) && token.children.length) {
      annotateInlineChildren(token.children, state)
    }
  }
}

/**
 * 遍历文档块里的 inline token，按源码顺序定位 text / code_inline 内容并写入 token.meta。
 * 传入 blocks（由 buildLiveBlocks 生成）以复用块边界；不传则内部构建。
 * 返回 blocks，便于调用方继续按块渲染。
 */
export function annotatePreviewTokens(source, tokens, blocks = null) {
  const list = Array.isArray(tokens) ? tokens : []
  const blockList = Array.isArray(blocks) ? blocks : buildLiveBlocks(source, list)

  for (const block of blockList) {
    if (!block || !Array.isArray(block.tokens)) continue
    if (block.type === 'fence' || block.type === 'code_block') continue
    const state = {
      source,
      cursor: Number.isInteger(block.from) ? block.from : 0,
      limit: Number.isInteger(block.contentTo) ? block.contentTo : String(source).length,
    }
    for (const token of block.tokens) {
      if (token && token.type === 'inline') annotateInlineChildren(token.children, state)
    }
  }
  return blockList
}

/** 为代码 token 计算块级源码范围（top-level 也适用） */
function codeRangeForToken(source, lineStarts, token) {
  if (!token || (token.type !== 'fence' && token.type !== 'code_block') || !Array.isArray(token.map)) return null
  const lineCount = lineStarts.length
  const startLine = Math.max(0, Math.min(lineCount - 1, Number(token.map[0]) || 0))
  const endLine = Math.max(startLine + 1, Math.min(lineCount, Number(token.map[1]) || startLine + 1))
  const from = lineStarts[startLine]
  const lastLine = Math.max(startLine, endLine - 1)
  const contentTo = lineContentEnd(source, lineStarts, lastLine)
  return { from, contentTo, startLine, endLine, type: token.type }
}

function splitLinesWithOffsets(content, start) {
  const lines = content.split('\n')
  let cursor = start
  return lines.map((line) => {
    const range = { start: cursor, end: cursor + line.length }
    cursor += line.length + 1
    return range
  })
}

function locateCodeLines(content, source, regionStart, regionEnd) {
  const lines = content.split('\n')
  let cursor = regionStart
  return lines.map((line) => {
    if (!line) {
      const newline = source.indexOf('\n', cursor)
      const boundary =
        newline >= 0 && newline <= regionEnd ? newline : Math.min(cursor, regionEnd)
      cursor = newline >= 0 && newline < regionEnd ? newline + 1 : Math.max(cursor, boundary)
      return { start: boundary, end: boundary }
    }
    const at = source.indexOf(line, cursor)
    if (at < 0 || at + line.length > regionEnd) return null
    cursor = at + line.length
    return { start: at, end: at + line.length }
  })
}

/**
 * 为单个代码块 DOM（pre/code）按行包裹映射 span。
 * 行与行之间的 \n 作为普通文本节点保留（不包在 span 内），因此 code.textContent 不变。
 */
export function annotateCodeBlockElement(root, blockInfo, source) {
  if (!root || !blockInfo) return
  const code = root.matches?.('pre')
    ? root.querySelector('code')
    : root.querySelector?.('pre code') || root.querySelector?.('code')
  if (!code) return
  const content = code.textContent ?? ''
  if (!content) return
  const rangeStart = Number.isInteger(blockInfo.from) ? blockInfo.from : 0
  let regionStart = rangeStart
  if (blockInfo.type === 'fence') {
    const firstNewline = source.indexOf('\n', rangeStart)
    if (firstNewline >= 0 && firstNewline < blockInfo.contentTo) regionStart = firstNewline + 1
  }
  const regionEnd = Number.isInteger(blockInfo.contentTo) ? blockInfo.contentTo : source.length
  let ranges = null
  const directStart = source.indexOf(content, regionStart)
  if (
    directStart >= 0 &&
    directStart + content.length <= regionEnd &&
    source.slice(directStart, directStart + content.length) === content
  ) {
    ranges = splitLinesWithOffsets(content, directStart)
  } else {
    ranges = locateCodeLines(content, source, regionStart, regionEnd)
  }
  const lines = content.split('\n')
  const fragment = document.createDocumentFragment()
  for (let index = 0; index < lines.length; index += 1) {
    const span = document.createElement('span')
    const range = ranges?.[index]
    if (range && Number.isInteger(range.start) && Number.isInteger(range.end)) {
      span.className = 'md-src-line'
      span.dataset.srcStart = String(range.start)
      span.dataset.srcEnd = String(range.end)
    }
    span.textContent = lines[index]
    fragment.appendChild(span)
    if (index < lines.length - 1) fragment.appendChild(document.createTextNode('\n'))
  }
  code.replaceChildren(fragment)
}

/**
 * 预览 article 渲染完成后，为所有代码块（含列表 / 引用内嵌套）标注代码行映射。
 * fence / code_block token 在文档流中的顺序与 DOM 中 pre 的顺序一致。
 */
export function annotatePreviewCodeBlocks(article, source, tokens) {
  if (!article) return
  const list = Array.isArray(tokens) ? tokens : []
  const lineStarts = buildLineStarts(source)
  const codeTokens = list
    .filter((token) => token && (token.type === 'fence' || token.type === 'code_block') && Array.isArray(token.map))
    .map((token) => ({ token, range: codeRangeForToken(source, lineStarts, token) }))
    .filter((item) => item.range)
  const pres = Array.from(article.querySelectorAll('pre'))
  const count = Math.min(codeTokens.length, pres.length)
  for (let index = 0; index < count; index += 1) {
    const pre = pres[index]
    const range = codeTokens[index].range
    pre.setAttribute('data-src-start', String(range.from))
    pre.setAttribute('data-src-end', String(range.contentTo))
    annotateCodeBlockElement(pre, range, source)
  }
}

function mappedSpanFor(node) {
  if (!node) return null
  const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : node
  if (!element || typeof element.closest !== 'function') return null
  return element.closest('.md-src-text, .md-src-line')
}

function spanSourceStart(span) {
  const start = Number(span?.dataset?.srcStart)
  return Number.isInteger(start) ? start : null
}

function spanSourceEnd(span) {
  const end = Number(span?.dataset?.srcEnd)
  return Number.isInteger(end) ? end : null
}

/**
 * 把选区端点换算为源码偏移。
 * - 端点在映射 span 内：源码起点 + span 内文本偏移（span 的文本与源码片段等长）
 * - 端点不在 span（元素边界 / 空白文本）：返回 null，由调用方回退到首尾映射 span
 */
function sourceOffsetAt(node, offset, span) {
  if (!span) return null
  const start = spanSourceStart(span)
  const end = spanSourceEnd(span)
  if (start === null || end === null) return null
  if (node.nodeType === Node.TEXT_NODE) {
    if (node.parentNode === span) {
      const textLength = span.textContent.length
      if (end - start === textLength) {
        return start + Math.max(0, Math.min(textLength, Number(offset) || 0))
      }
      // 理论上不会出现（映射 span 只包裹等长片段）；端点落在边界时仍可安全定位
      if (offset === 0) return start
      if (offset === textLength) return end
      return null
    }
    if (span.contains(node)) {
      const range = document.createRange()
      range.setStart(span, 0)
      range.setEnd(node, offset)
      const local = range.toString().length
      return end - start === span.textContent.length ? start + local : null
    }
  } else if (node === span) {
    if (offset === 0) return start
    if (offset === span.childNodes.length) return end
  }
  return null
}

/**
 * 把预览区当前 DOM Selection 换算为源码范围。
 * 只有完整落在 article 内、且能映射到首尾源码位置的选区才返回结果；否则返回 null。
 * @returns {{start:number,end:number,text:string}|null}
 */
export function resolvePreviewSelection(article, source) {
  if (!article || typeof window === 'undefined' || typeof window.getSelection !== 'function') return null
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  if (!range || range.collapsed) return null
  if (!article.contains(range.startContainer) || !article.contains(range.endContainer)) return null
  const startSpan = mappedSpanFor(range.startContainer)
  const endSpan = mappedSpanFor(range.endContainer)
  let start = sourceOffsetAt(range.startContainer, range.startOffset, startSpan)
  let end = sourceOffsetAt(range.endContainer, range.endOffset, endSpan)

  // 常见情况：首尾端点都落在映射 span 内，直接换算即可（无需扫描整篇选区 span）
  if (start === null || end === null) {
    const spans = Array.from(article.querySelectorAll('.md-src-text, .md-src-line'))
    if (!spans.length) return null
    const selectedSpans = []
    for (const span of spans) {
      try {
        if (range.intersectsNode(span)) selectedSpans.push(span)
      } catch {
        // 忽略已脱离 DOM 的节点
      }
    }
    if (!selectedSpans.length) return null
    if (start === null) {
      // 非映射文本节点（含非空白字符）说明选区起点无法定位，宁可拒绝也不要猜测
      if (range.startContainer.nodeType === Node.TEXT_NODE) {
        const text = String(range.startContainer.nodeValue || '')
        if (text.trim() !== '') return null
      }
      start = spanSourceStart(selectedSpans[0])
    }
    if (end === null) {
      if (range.endContainer.nodeType === Node.TEXT_NODE) {
        const text = String(range.endContainer.nodeValue || '')
        if (text.trim() !== '') return null
      }
      end = spanSourceEnd(selectedSpans[selectedSpans.length - 1])
    }
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start) return null
  const max = String(source ?? '').length
  if (start < 0 || end > max) return null
  return { start, end, text: String(source).slice(start, end) }
}
