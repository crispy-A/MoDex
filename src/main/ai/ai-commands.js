'use strict'

/**
 * AI 指令契约（主进程侧，CommonJS）。
 *
 * 与 src/renderer/js/ai-commands.js 的常量保持一致（tests/ai-commands-contract.test.mjs 守护），
 * 目的：settings.aiCustomCommands 的清洗在主进程 state-store 完成（不信任渲染层传入的任意结构），
 * 而渲染层用同一套规则做即时校验。两端各自实现清洗函数，但枚举/上限/正则只有一份口径。
 */

const COMMAND_ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/
const COMMAND_BUILTIN_PREFIX = 'builtin:'
const COMMAND_SCOPES = Object.freeze(['selection', 'document', 'none'])
const COMMAND_APPLIES = Object.freeze(['insert', 'replace', 'append', 'document', 'none'])
const COMMAND_LABEL_MAX = 24
const COMMAND_PROMPT_MAX = 2000
const MAX_CUSTOM_COMMANDS = 40

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function clip(value, max) {
  const text = String(value ?? '').replace(/\r\n?/g, '\n')
  return text.length > max ? text.slice(0, max) : text
}

/** 清洗单条自定义指令；不合法返回 null（与渲染层 sanitizeCommand 行为一致） */
function sanitizeCommand(raw) {
  if (!isPlainObject(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!COMMAND_ID_PATTERN.test(id)) return null
  const label = clip(raw.label, COMMAND_LABEL_MAX).trim()
  if (!label) return null
  const prompt = clip(raw.prompt, COMMAND_PROMPT_MAX).trim()
  if (!prompt) return null
  const scope = COMMAND_SCOPES.includes(raw.scope) ? raw.scope : 'none'
  const apply = COMMAND_APPLIES.includes(raw.apply) ? raw.apply : 'none'
  return { id, label, prompt, scope, apply }
}

/** 清洗自定义指令列表：去重、剔除非法项与 builtin: 前缀、上限 MAX_CUSTOM_COMMANDS，保持输入顺序 */
function sanitizeCustomCommands(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const result = []
  for (const raw of list) {
    if (result.length >= MAX_CUSTOM_COMMANDS) break
    const command = sanitizeCommand(raw)
    if (!command) continue
    if (command.id.startsWith(COMMAND_BUILTIN_PREFIX)) continue
    if (seen.has(command.id)) continue
    seen.add(command.id)
    result.push(command)
  }
  return result
}

module.exports = {
  COMMAND_ID_PATTERN,
  COMMAND_BUILTIN_PREFIX,
  COMMAND_SCOPES,
  COMMAND_APPLIES,
  COMMAND_LABEL_MAX,
  COMMAND_PROMPT_MAX,
  MAX_CUSTOM_COMMANDS,
  sanitizeCommand,
  sanitizeCustomCommands,
}
