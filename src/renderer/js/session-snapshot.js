/**
 * AI 会话快照（纯函数，可单测）。
 *
 * 渲染层把内存中的会话裁剪成可持久化的形状：剔除流式中间态，并保留主进程
 * ai-store 能识别的**全部**字段（含 `model` 与 `incompleteReason`）。
 *
 * 之前这里是手写对象字面量逐字段挑选，导致 `message.model` 与
 * `message.incompleteReason` 被静默丢弃：恢复历史后模型标签显示当前模型、
 * 截断原因消失。字段清单集中在此，新增字段只需改一处并有单测兜底。
 *
 * 这里只负责「不丢字段、不留瞬态」；最终清洗仍由主进程 `ai-store` 负责。
 */

/** 每条消息需要持久化的字段（顺序即快照中的输出顺序） */
export const SESSION_MESSAGE_FIELDS = Object.freeze([
  'id',
  'role',
  'model',
  'content',
  'reasoning',
  'status',
  'incompleteReason',
  'usage',
  'error',
  'durationMs',
  'createdAt',
  // 用户消息随附的上下文类型（selection / document），用于恢复后显示角标
  'contextKind',
])

function nonEmptyString(value) {
  return typeof value === 'string' && value ? value : undefined
}

/**
 * 单条消息 -> 可持久化快照。
 * @param {object} message
 * @param {() => number} [now] 时间来源（便于测试固定时间）
 * @returns {object|null} streaming 中的占位消息返回 null（不落盘），非法输入同样返回 null
 */
export function snapshotMessage(message, now = Date.now) {
  if (!message || typeof message !== 'object') return null
  // 流式回答还在生成，落盘会留下半截内容；完成后会再存一次
  if (message.status === 'streaming') return null
  return {
    id: message.id,
    role: message.role,
    model: nonEmptyString(message.model),
    content: String(message.content || ''),
    reasoning: String(message.reasoning || ''),
    status: message.status || 'done',
    incompleteReason: nonEmptyString(message.incompleteReason),
    usage: message.usage || undefined,
    error: message.error || undefined,
    durationMs: Number(message.durationMs) || undefined,
    createdAt: message.createdAt || now(),
    contextKind: nonEmptyString(message.contextKind),
  }
}

/**
 * 会话 -> 可持久化快照。
 * @param {object} session 渲染层内存中的会话
 * @param {{fallbackModel?: string, now?: () => number}} [options]
 *   fallbackModel：会话自身没有 model 时使用的模型 id（主进程会再兜底）
 * @returns {object|null}
 */
export function buildSessionSnapshot(session, { fallbackModel = '', now = Date.now } = {}) {
  if (!session) return null
  const messages = (Array.isArray(session.messages) ? session.messages : [])
    .map((message) => snapshotMessage(message, now))
    .filter(Boolean)
  return {
    id: session.id,
    title: session.title,
    model: session.model || fallbackModel,
    createdAt: session.createdAt,
    updatedAt: now(),
    messages,
  }
}
