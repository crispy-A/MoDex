/**
 * 行级 diff（纯函数，可单测）。
 *
 * 输出结构：
 *   {
 *     hunks: Array<{
 *       oldStart, oldEnd,   // 原文行区间 [start, end)，只覆盖「被替换 / 删除」的行，不含上下文
 *       added, removed,     // 该 hunk 新增 / 删除的行数
 *       newLines,           // 该 hunk 的新文本行数（= added）
 *       newText,            // 该 hunk 的新文本（只含新增行；纯删除时为 ''）
 *       lines: Array<{ type: 'context'|'remove'|'add', text, oldNo?, newNo? }>  // 含前后上下文，仅用于显示
 *     }>,
 *     stats: { added, removed, unchanged }
 *   }
 *
 * 不变量：对原文应用「全部 hunk」必须得到修改后全文（见 tests/diff.test.mjs）。
 * 相邻变更之间只要有 ≥ 1 行相同内容，就拆成两个 hunk（便于用户逐处勾选）。
 * 超过 maxLines 返回 null（调用方退化为整段替换）。
 *
 * 行按 '\n' 切分；行尾的 '\r' 保留在 text 中（CRLF 文件按原样比较）。
 */

const DEFAULT_MAX_LINES = 5000
/** 每个 hunk 前后各保留的上下文行数（仅用于显示） */
const CONTEXT = 3
/** 中间段超过此行数时不再做 LCS，退化为「整段替换」一个大 hunk */
const LCS_LIMIT = 1500

/**
 * 按 '\n' 切分。空串视为 1 个空行（与 ''.split('\n') 一致），
 * 这样「空文档 → 有内容」的 diff 才能正确表达为第 0 行的替换。
 */
function splitLines(text) {
  return String(text ?? '').split('\n')
}

function sameLine(a, b) {
  return a === b
}

/**
 * 计算 a → b 的编辑脚本：Array<{ type: 'same'|'del'|'add', aIndex?, bIndex? }>
 * 先剥公共前缀 / 后缀，中间段用 LCS 动态规划（中间段通常很短）。
 */
function editScript(a, b) {
  let prefix = 0
  const minLen = Math.min(a.length, b.length)
  while (prefix < minLen && sameLine(a[prefix], b[prefix])) prefix += 1
  let suffix = 0
  while (suffix < minLen - prefix && sameLine(a[a.length - 1 - suffix], b[b.length - 1 - suffix])) suffix += 1

  const ops = []
  for (let i = 0; i < prefix; i += 1) ops.push({ type: 'same', aIndex: i, bIndex: i })
  const aMid = a.slice(prefix, a.length - suffix)
  const bMid = b.slice(prefix, b.length - suffix)
  ops.push(...lcsScript(aMid, bMid, prefix))
  for (let i = 0; i < suffix; i += 1) {
    ops.push({ type: 'same', aIndex: a.length - suffix + i, bIndex: b.length - suffix + i })
  }
  return ops
}

/** 中间段的 LCS 编辑脚本（滚动数组按行比较）。add 操作带 aIndex = 插入点（原第几行之前） */
function lcsScript(a, b, offset) {
  const n = a.length
  const m = b.length
  if (n === 0 && m === 0) return []
  if (n > LCS_LIMIT || m > LCS_LIMIT) {
    const ops = []
    for (let i = 0; i < n; i += 1) ops.push({ type: 'del', aIndex: offset + i })
    for (let j = 0; j < m; j += 1) ops.push({ type: 'add', aIndex: offset + n, bIndex: offset + j })
    return ops
  }
  const width = m + 1
  const dp = new Uint16Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * width + j] = sameLine(a[i], b[j])
        ? dp[(i + 1) * width + (j + 1)] + 1
        : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)])
    }
  }
  const ops = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (sameLine(a[i], b[j])) {
      ops.push({ type: 'same', aIndex: offset + i, bIndex: offset + j })
      i += 1
      j += 1
    } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
      ops.push({ type: 'del', aIndex: offset + i })
      i += 1
    } else {
      ops.push({ type: 'add', aIndex: offset + i, bIndex: offset + j })
      j += 1
    }
  }
  while (i < n) {
    ops.push({ type: 'del', aIndex: offset + i })
    i += 1
  }
  while (j < m) {
    ops.push({ type: 'add', aIndex: offset + n, bIndex: offset + j })
    j += 1
  }
  return ops
}

/**
 * 把编辑脚本按 hunk 分组：连续的 del/add 为一个变更块；遇到 same 行即结束当前块。
 * 上下文行只追加到 lines 供显示，不影响 oldStart/oldEnd/newText。
 */
function groupHunks(ops, aLines, bLines) {
  const hunks = []
  const stats = { added: 0, removed: 0, unchanged: 0 }
  let current = null

  const openHunk = (op) => {
    // del：从该行开始替换；add：aIndex 是插入点（该行之前），oldStart === oldEnd 表示纯插入
    const oldStart = op.aIndex
    current = {
      oldStart,
      oldEnd: oldStart,
      newStart: op.bIndex ?? op.aIndex,
      newEnd: op.bIndex ?? op.aIndex,
      added: 0,
      removed: 0,
      lines: [],
    }
    // 前置上下文：最多 CONTEXT 行，且不与上一个 hunk 的变更区重叠
    for (let k = CONTEXT; k >= 1; k -= 1) {
      const idx = oldStart - k
      if (idx < 0) continue
      const prev = hunks[hunks.length - 1]
      if (prev && idx < prev.oldEnd) continue
      current.lines.push({ type: 'context', text: aLines[idx], oldNo: idx, newNo: idx })
    }
  }

  const closeHunk = () => {
    if (!current) return
    // 后置上下文：最多 CONTEXT 行，且不越过下一个变更（调用方在遇到 same 时先 close，这里只补显示）
    for (let k = 0; k < CONTEXT; k += 1) {
      const idx = current.oldEnd + k
      if (idx >= aLines.length) break
      current.lines.push({ type: 'context', text: aLines[idx], oldNo: idx, newNo: idx })
    }
    current.newText = current.lines
      .filter((line) => line.type === 'add')
      .map((line) => line.text)
      .join('\n')
    current.newLines = current.added
    hunks.push(current)
    current = null
  }

  for (const op of ops) {
    if (op.type === 'same') {
      stats.unchanged += 1
      // 变更块之间只要有 1 行相同就拆开：用户可以逐处勾选
      closeHunk()
      continue
    }
    if (!current) openHunk(op)
    if (op.type === 'del') {
      stats.removed += 1
      current.removed += 1
      current.lines.push({ type: 'remove', text: aLines[op.aIndex], oldNo: op.aIndex })
      current.oldEnd = op.aIndex + 1
    } else {
      stats.added += 1
      current.added += 1
      current.lines.push({ type: 'add', text: bLines[op.bIndex], newNo: op.bIndex })
      current.newEnd = op.bIndex + 1
    }
  }
  closeHunk()
  return { hunks, stats }
}

/**
 * @param {string} originalText
 * @param {string} modifiedText
 * @param {{ maxLines?: number }} [options]
 */
export function diffLines(originalText, modifiedText, options = {}) {
  const maxLines = Number.isFinite(options.maxLines) ? options.maxLines : DEFAULT_MAX_LINES
  const a = splitLines(originalText)
  const b = splitLines(modifiedText)
  if (a.length > maxLines || b.length > maxLines) return null
  if (a.length === b.length && a.every((line, index) => sameLine(line, b[index]))) {
    return { hunks: [], stats: { added: 0, removed: 0, unchanged: a.length } }
  }
  const ops = editScript(a, b)
  return groupHunks(ops, a, b)
}

export { splitLines, editScript, groupHunks, DEFAULT_MAX_LINES, CONTEXT, LCS_LIMIT }
