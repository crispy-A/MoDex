/**
 * 编辑器共享纯函数（不访问 DOM）。
 * textarea 编辑器与实时渲染编辑器（CM6）共用 Tab 缩进、列表续写与查找匹配规则，
 * 保证两种编辑面的行为一致、可单测。
 */

/** 查找匹配构建（大小写不敏感、普通子串） */
export function collectMatches(value, query) {
  const matches = []
  const needle = String(query ?? '')
  if (!needle) return matches
  const haystack = String(value ?? '').toLowerCase()
  const lowerNeedle = needle.toLowerCase()
  let from = 0
  while (from <= haystack.length) {
    const at = haystack.indexOf(lowerNeedle, from)
    if (at < 0) break
    matches.push({ start: at, end: at + needle.length })
    from = at + Math.max(1, needle.length)
  }
  return matches
}

/** 判断位置是否落在未闭合的代码围栏内 */
export function insideFence(value, position) {
  const before = value.slice(0, position)
  const fences = before.match(/^ {0,3}(?:```|~~~)/gm)
  return Boolean(fences && fences.length % 2 === 1)
}

/** 把索引夹到 [0, max] 的整数（非法输入按 0 处理） */
export function clampIndex(value, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0
  return Math.max(0, Math.min(max, Math.trunc(number)))
}

/**
 * 识别列表 / 引用前缀（纯函数，供列表续写与单测共用）。
 * 返回 { prefix, content }：prefix 为下一行要续写的前缀，content 为当前行前缀之后的内容。
 */
export function detectListPrefix(line) {
  let match = /^(\s*)([-*+])\s+\[[ xX]\]\s+/.exec(line)
  if (match) {
    return {
      prefix: `${match[1]}${match[2]} [ ] `,
      content: line.slice(match[0].length),
    }
  }
  match = /^(\s*)([-*+])\s+/.exec(line)
  if (match) return { prefix: `${match[1]}${match[2]} `, content: line.slice(match[0].length) }
  match = /^(\s*)(\d+)\.\s+/.exec(line)
  if (match) {
    return {
      prefix: `${match[1]}${Number(match[2]) + 1}. `,
      content: line.slice(match[0].length),
    }
  }
  match = /^(\s*)>\s?/.exec(line)
  if (match) return { prefix: `${match[1]}> `, content: line.slice(match[0].length) }
  return null
}

/**
 * Tab / Shift+Tab 缩进编辑计划（纯函数，供 handleTab 与单测共用）。
 * - 单行缩进 → { kind: 'insert', text }：在光标 / 选区处插入空格（替换选区语义与旧实现一致）
 * - 多行缩进、单行反缩进、多行反缩进 → { kind: 'replace', from, to, text, selectionStart, selectionEnd }：
 *   把 [from, to) 替换为 text 后恢复期望选区，区块计算与选区偏移与旧 replaceValue 实现完全等价，
 *   只是写入改走可撤销的 execCommand 路径
 * - Shift+Tab 没有可删除的缩进 → null（不改内容）
 */
export function planTabEdit(value, start, end, { shiftKey = false, size = 2 } = {}) {
  const text = String(value ?? '')
  const from = clampIndex(start, text.length)
  const to = Math.max(from, clampIndex(end, text.length))
  const tab = Number(size) === 4 ? 4 : 2
  const selection = text.slice(from, to)
  const lineStart = text.lastIndexOf('\n', from - 1) + 1

  if (!shiftKey) {
    if (!selection.includes('\n')) return { kind: 'insert', text: ' '.repeat(tab) }
    const nextBreak = text.indexOf('\n', to)
    const blockEnd = nextBreak < 0 ? text.length : nextBreak
    const lines = text.slice(lineStart, blockEnd).split('\n')
    const indent = ' '.repeat(tab)
    return {
      kind: 'replace',
      from: lineStart,
      to: blockEnd,
      text: lines.map((line) => `${indent}${line}`).join('\n'),
      selectionStart: from + tab,
      selectionEnd: to + lines.length * tab,
    }
  }

  // Shift+Tab：删除缩进，使缩进回到 Tab 宽度的倍数（单行 / 多行共用同一规则）
  if (!selection.includes('\n')) {
    const indentCount = /^ */.exec(text.slice(lineStart))[0].length
    if (indentCount === 0) return null
    const remove = indentCount % tab === 0 ? Math.min(tab, indentCount) : indentCount % tab
    return {
      kind: 'replace',
      from: lineStart,
      to: lineStart + remove,
      text: '',
      selectionStart: Math.max(lineStart, from - remove),
      selectionEnd: Math.max(lineStart, to - remove),
    }
  }

  const nextBreak = text.indexOf('\n', to)
  const blockEnd = nextBreak < 0 ? text.length : nextBreak
  const lines = text.slice(lineStart, blockEnd).split('\n')
  let firstRemoved = 0
  let totalRemoved = 0
  const nextLines = lines.map((line, index) => {
    const indentCount = /^ */.exec(line)[0].length
    if (indentCount === 0) return line
    const remove = indentCount % tab === 0 ? Math.min(tab, indentCount) : indentCount % tab
    if (index === 0) firstRemoved = remove
    totalRemoved += remove
    return line.slice(remove)
  })
  const selectionStart = Math.max(lineStart, from - firstRemoved)
  const selectionEnd = Math.max(lineStart, to - totalRemoved)
  // 多行里没有任何一行带缩进：内容不变时直接返回 null（旧实现会整段重写等价内容并破坏撤销栈）；
  // 仅当旧实现的选区收敛会改变选区（文档首字符为换行且选区从 0 开始时）才保留 replace 计划。
  if (totalRemoved === 0 && selectionStart === from && selectionEnd === to) return null
  return {
    kind: 'replace',
    from: lineStart,
    to: blockEnd,
    text: nextLines.join('\n'),
    selectionStart,
    selectionEnd,
  }
}

/**
 * 列表自动续写 / 退出计划（纯函数，供 handleEnter 与单测共用）：
 * - 有选区、位于未闭合代码围栏内、或当前行不是列表项 → null（交给编辑器默认换行）
 * - 空列表项 → { kind: 'replace', from, to, text, selectionStart, selectionEnd }：退格到缩进（可撤销）
 * - 非空列表项 → { kind: 'insert', text }：在光标处插入「换行 + 续写前缀」（可撤销）
 */
export function planListEnterEdit(value, start, end = start) {
  const text = String(value ?? '')
  const caret = clampIndex(start, text.length)
  const selectionEnd = clampIndex(end, text.length)
  if (caret !== selectionEnd) return null
  if (insideFence(text, caret)) return null
  const lineStart = text.lastIndexOf('\n', caret - 1) + 1
  const line = text.slice(lineStart, caret)
  const info = detectListPrefix(line)
  if (!info) return null
  if (!info.content.trim()) {
    // 空列表项：回车退出列表，仅保留缩进
    const indent = /^\s*/.exec(line)[0]
    return {
      kind: 'replace',
      from: lineStart,
      to: caret,
      text: indent,
      selectionStart: lineStart + indent.length,
      selectionEnd: lineStart + indent.length,
    }
  }
  return { kind: 'insert', text: `\n${info.prefix}` }
}
