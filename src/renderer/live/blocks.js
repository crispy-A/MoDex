/**
 * 实时渲染的块切分与选区判定（纯函数，不依赖 CM6 / DOM）。
 *
 * 数据来源是 markdown-it 的 token 流：顶层 token 的 map 给出 [startLine, endLine)
 * 行范围（0 起始），据此换算为源码字符偏移。渲染用 token 切片与全文档 env 由调用方负责，
 * 这样引用式链接等跨块定义不会因为分块渲染而失效。
 */

/** 计算每一行起始字符偏移（按 \n 分行；最后一行可能为空行） */
export function buildLineStarts(source) {
  const starts = [0]
  for (let index = 0; index < source.length; index += 1) {
    if (source.charCodeAt(index) === 10) starts.push(index + 1)
  }
  return starts
}

/** 第 index 行（0 起始）内容结束偏移：不含行尾的 \n（CRLF 的 \r 留在内容内） */
export function lineContentEnd(source, lineStarts, index) {
  if (index + 1 < lineStarts.length) return lineStarts[index + 1] - 1
  return source.length
}

/**
 * 把 markdown-it token 流按顶层块分组。
 * @param {string} source
 * @param {Array} tokens
 * @returns {Array<{startLine:number,endLine:number,from:number,to:number,contentFrom:number,contentTo:number,type:string,tokens:Array}>}
 */
export function buildLiveBlocks(source, tokens) {
  const text = String(source ?? '')
  const lineStarts = buildLineStarts(text)
  const lineCount = lineStarts.length
  const list = Array.isArray(tokens) ? tokens : []
  const blocks = []
  let index = 0

  while (index < list.length) {
    const token = list[index]
    if (token.level !== 0 || !Array.isArray(token.map) || token.map.length < 2) {
      index += 1
      continue
    }
    let endIndex = index + 1
    if (token.nesting === 1) {
      let depth = 0
      while (endIndex - 1 < list.length) {
        const current = list[endIndex - 1]
        if (current.nesting === 1) depth += 1
        else if (current.nesting === -1) depth -= 1
        if (depth <= 0) break
        endIndex += 1
      }
    }
    const startLine = Math.max(0, Math.min(lineCount - 1, Number(token.map[0]) || 0))
    let endLine = Math.max(startLine + 1, Math.min(lineCount, Number(token.map[1]) || startLine + 1))
    const type = token.type.replace(/_open$/, '')
    // 列表 / 引用等块 token 的 map 会把块后的空白行算进来；这些空白行不属于可见内容，
    // 去掉它们可避免 Widget 吞掉块间空行，并让光标落在空行时不激活上一块。
    // 代码块内部的空行可能是正文（未闭合围栏等），保持原范围不动。
    if (type !== 'fence' && type !== 'code_block') {
      while (endLine > startLine + 1) {
        const lineStart = lineStarts[endLine - 1]
        const lineEnd = lineContentEnd(text, lineStarts, endLine - 1)
        if (text.slice(lineStart, lineEnd).trim() !== '') break
        endLine -= 1
      }
    }
    const from = lineStarts[startLine]
    const lastLine = Math.max(startLine, endLine - 1)
    const contentTo = lineContentEnd(text, lineStarts, lastLine)
    blocks.push({
      startLine,
      endLine,
      from,
      to: contentTo,
      contentFrom: from,
      contentTo,
      type,
      tokens: list.slice(index, endIndex),
    })
    index = endIndex
  }

  return blocks
}

/**
 * 选区是否落在块内（用于决定显示源码还是渲染 Widget）。
 * - 折叠光标：光标在该块内容范围内（含内容末尾）→ 激活
 * - 非折叠选区：与块内容范围有交集 → 激活
 * 末尾换行/块尾空白行不计入内容范围，避免光标在下一行时仍把上一块当活动块。
 * @param {{contentFrom:number,contentTo:number}} block
 * @param {{from:number,to:number}} range
 */
export function blockIsActive(block, range) {
  if (!block || !range) return false
  const from = Number(range.from)
  const to = Number(range.to)
  if (!Number.isFinite(from) || !Number.isFinite(to)) return false
  if (from === to) return from >= block.contentFrom && from <= block.contentTo
  return from <= block.contentTo && to > block.contentFrom
}

/** 返回被任一选区激活的块下标集合（用于跳过 Widget 替换） */
export function activeBlockIndexes(blocks, ranges) {
  const active = new Set()
  if (!Array.isArray(blocks) || !Array.isArray(ranges)) return active
  for (let index = 0; index < blocks.length; index += 1) {
    if (ranges.some((range) => blockIsActive(blocks[index], range))) active.add(index)
  }
  return active
}

/** 找到包含指定字符位置（内容范围）的块下标；找不到返回 -1 */
export function blockIndexAt(blocks, position) {
  if (!Array.isArray(blocks)) return -1
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index]
    if (position >= block.contentFrom && position <= block.contentTo) return index
  }
  return -1
}
