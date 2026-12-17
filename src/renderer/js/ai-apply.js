/**
 * MoDex · AI 写回辅助（纯函数）
 *
 * 审阅态（ai-agent.js）与历史弹窗共用的纯计算：
 * - applyHunks：把选中的 hunk 应用到原文（从后往前，避免行号漂移）
 * - looksTruncated：检测模型偷懒省略内容的迹象
 * - appendDocument / insertDocument：追加 / 插入式写回的文本合成（不修改原文字节）
 * - composeEditedText：按「回答去向」把剥壳后的回答合成为修改后的文本，并拒绝空回答
 * - resolveReviewOutcome：审阅态状态判定（ready / empty / oversize）与告警文案
 * - buildEditSettlement：Agent 请求终态 → settle 结果（仅 done 视为可写回的成功）
 *
 * 不接触 DOM、IPC 与 API Key；行级 diff 本身在 diff.js。
 */

/** 写回审阅态的默认行数上限（与 diff.js 的 DEFAULT_MAX_LINES 同口径：超过则不逐块对比） */
export const DEFAULT_REVIEW_LINES = 5000
/** 回答被截断（incomplete）时，Agent 路径不得写回文档 */
export const INCOMPLETE_WRITEBACK_MESSAGE = '回答被截断，未写回文档，请重试'
/** 用户停止生成时，Agent 路径不写回文档 */
export const CANCELLED_WRITEBACK_MESSAGE = '已停止生成，未写回文档'
/** 回复剥壳后为空：不得进入可「保留全部」的审阅态 */
export const EMPTY_REPLY_MESSAGE = '模型返回了空内容，未写回文档，请重试'
/** 模型返回明显短于原文且带省略迹象时的告警 */
export const TRUNCATED_WARNING = '模型返回的内容明显短于原文，可能省略了部分内容，请逐块确认。'

/**
 * 把 hunk 应用到原文副本：按 oldStart/oldEnd 替换为 hunk 的新文本（用户编辑后的）。
 * 注意：只新增「一个空行」的 hunk 其 newText 恰好也是 ''（与纯删除同形），
 * 因此优先用 `added` 行数判断是否纯删除；没有 `added` 字段（手工构造的 hunk）时才按 newText 是否为空判断。
 */
export function applyHunks(original, hunks) {
  const lines = original.split('\n')
  // 从后往前应用，避免前面的替换改变后面的行号
  const sorted = [...hunks].sort((a, b) => b.oldStart - a.oldStart)
  for (const hunk of sorted) {
    let replacement
    if (Number.isInteger(hunk.added)) {
      replacement = hunk.added > 0 ? String(hunk.newText ?? '').split('\n') : []
    } else {
      replacement = hunk.newText ? String(hunk.newText).split('\n') : []
    }
    lines.splice(hunk.oldStart, hunk.oldEnd - hunk.oldStart, ...replacement)
  }
  return lines.join('\n')
}

/** 模型偷懒的迹象：新文远短于原文且出现省略模式 */
export function looksTruncated(original, modified) {
  if (modified.length >= original.length * 0.5) return false
  return /(\.\.\.|…{2,}|（其余|其余不变|以下省略)/.test(modified)
}

/**
 * 追加式写回的文本合成：把回答追加到原文末尾，不改动原文字节。
 * 分隔规则（只影响拼接处）：
 * - 原文为空 → 直接返回回答
 * - 原文以 `\n\n` 结尾 → 直接拼接
 * - 原文以单个 `\n` 结尾 → 补一个 `\n`（空出一行）
 * - 原文不以换行结尾 → 补 `\n\n`
 * 回答为空时原样返回原文（调用方 composeEditedText 已先拒绝空回答）。
 */
export function appendDocument(original, text) {
  const source = String(original ?? '')
  const addition = String(text ?? '')
  if (!addition) return source
  if (!source) return addition
  if (source.endsWith('\n\n')) return source + addition
  if (source.endsWith('\n')) return `${source}\n${addition}`
  return `${source}\n\n${addition}`
}

/**
 * 插入式写回的文本合成：把回答插入到原文的 position 处，不改动原文字节。
 * position clamp 到 [0, original.length]；非数字 / 非有限值回落到文末（与「插到光标处」的保守兜底一致），
 * 小数按字符串下标向下取整。回答为空时原样返回原文。
 */
export function insertDocument(original, position, text) {
  const source = String(original ?? '')
  const addition = String(text ?? '')
  if (!addition) return source
  const raw = Number(position)
  const index = Number.isFinite(raw) ? Math.min(Math.max(Math.trunc(raw), 0), source.length) : source.length
  return source.slice(0, index) + addition + source.slice(index)
}

/** 回答剥壳后是否为空（只含空白也算空） */
export function isBlankAnswer(text) {
  return !String(text ?? '').trim()
}

/**
 * 按「回答去向」把剥壳后的回答合成为修改后的文本（纯函数，供审阅态与单测使用）。
 * - replace：回答就是选区的新文本
 * - insert：把回答插入到 original 的 position 处
 * - append：把回答追加到 original 文末
 * - document：回答就是完整的新全文
 * 空回答（剥壳后只剩空白）一律拒绝：不得进入可「保留全部」的审阅态，
 * 也避免 document 模式把原文非空的文档静默清空。
 * @returns {{ ok: true, modified: string } | { ok: false, modified: string, error: string }}
 */
export function composeEditedText({ mode = 'document', original = '', position = 0, reply = '' } = {}) {
  const source = String(original ?? '')
  const answer = String(reply ?? '')
  if (isBlankAnswer(answer)) return { ok: false, modified: source, error: EMPTY_REPLY_MESSAGE }
  if (mode === 'replace') return { ok: true, modified: answer }
  if (mode === 'append') return { ok: true, modified: appendDocument(source, answer) }
  if (mode === 'insert') return { ok: true, modified: insertDocument(source, position, answer) }
  return { ok: true, modified: answer }
}

/** 长文降级（diffLines 返回 null）时的告警文案：说明无法逐块对比、直接替换可 Ctrl+Z 撤销 */
export function oversizeWarning(mode = 'document', maxLines = DEFAULT_REVIEW_LINES) {
  const limit = Number.isFinite(Number(maxLines)) && Number(maxLines) > 0 ? Math.round(Number(maxLines)) : DEFAULT_REVIEW_LINES
  if (mode === 'replace') {
    return `选中的内容超过 ${limit} 行，无法逐块对比；直接替换会覆盖选中内容，可用 Ctrl+Z 撤销。`
  }
  return `文档过长（超过 ${limit} 行），无法逐块对比；直接替换会更新整篇文档，可用 Ctrl+Z 撤销。`
}

/**
 * 审阅态状态判定（纯函数）：
 * - diff 为 null（任一侧超过行数上限）→ 'oversize'：不得静默整段替换，必须由用户点「直接替换」
 * - 没有任何 hunk → 'empty'（没有检测到改动）
 * - 否则 → 'ready'（内容疑似被省略时带告警）
 * @param {{ mode?: string, original?: string, modified?: string, diff?: object|null, maxLines?: number }} [input]
 * @returns {{ status: 'ready'|'empty'|'oversize', warning: string }}
 */
export function resolveReviewOutcome({
  mode = 'document',
  original = '',
  modified = '',
  diff = null,
  maxLines = DEFAULT_REVIEW_LINES,
} = {}) {
  if (!diff || !Array.isArray(diff.hunks)) return { status: 'oversize', warning: oversizeWarning(mode, maxLines) }
  if (diff.hunks.length === 0) return { status: 'empty', warning: '' }
  const warning = looksTruncated(String(original ?? ''), String(modified ?? '')) ? TRUNCATED_WARNING : ''
  return { status: 'ready', warning }
}

/**
 * Agent 请求终态 → settle 结果（纯函数）：
 * - 仅 status === 'done' 时 ok:true，回答才能进入审阅态写回
 * - incomplete（回答被截断）→ ok:false + 明确错误「回答被截断，未写回文档，请重试」
 * - cancelled（用户停止生成）→ ok:false + 「已停止生成，未写回文档」
 * - error → ok:false，透传错误码与文案（缺省 UNKNOWN）
 * @param {string} status 消息终态（done / incomplete / cancelled / error）
 * @param {{ text?: string, error?: { code?: string, message?: string }|null }} [payload]
 * @returns {{ ok: boolean, text: string, status: string, error?: { code: string, message: string } }}
 */
export function buildEditSettlement(status, { text = '', error = null } = {}) {
  const content = String(text ?? '')
  if (status === 'done') return { ok: true, text: content, status: 'done' }
  if (status === 'incomplete') {
    return {
      ok: false,
      text: content,
      status: 'incomplete',
      error: { code: 'INCOMPLETE', message: INCOMPLETE_WRITEBACK_MESSAGE },
    }
  }
  if (status === 'cancelled') {
    return {
      ok: false,
      text: content,
      status: 'cancelled',
      error: { code: 'CANCELLED', message: CANCELLED_WRITEBACK_MESSAGE },
    }
  }
  const code = error && error.code ? String(error.code) : 'UNKNOWN'
  const message = error && error.message ? String(error.message) : '请求失败，请重试'
  return { ok: false, text: content, status: status || 'error', error: { code, message } }
}
