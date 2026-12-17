/**
 * MoDex · AI 指令（纯函数，可单测）
 *
 * 指令 = 一段预设的提示词 + 作用域 + 回答去向。内置指令随应用发布，
 * 自定义指令保存在 settings.aiCustomCommands，两者在渲染层合并后渲染为：
 *   - 欢迎区快捷卡片（scope 匹配时可用）
 *   - 输入框「/」命令菜单
 *   - 编辑器右键菜单「AI →」子项
 *
 * 字段契约（与 docs/AI-PANEL-SPEC.md §3.11 / §3.12 一致）：
 *   id      string  /^[A-Za-z0-9_-]{1,40}$/；内置指令以 "builtin:" 开头，自定义指令不允许占用该前缀
 *   label   string  1–24 字符
 *   prompt  string  1–2000 字符
 *   scope   'selection' | 'document' | 'none'   发送时需要附带什么（附带内容）
 *   apply   'insert' | 'replace' | 'append' | 'document' | 'none'
 *           回答去向（回答如何写回文档）：replace 替换选区；insert 插入到光标（有选区时插到选区末尾）；
 *           append 追加到文末；document 回答是「完整的新全文」，整篇替换；none 仅回答、不写回。
 *           「scope = 附带内容；apply = 回答去向」两者独立：写回类一律先进入编辑区审阅态。
 *   builtin boolean（只读，由代码写入；导入/设置中的该字段被忽略）
 */

const ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/
const BUILTIN_PREFIX = 'builtin:'
const SCOPES = Object.freeze(['selection', 'document', 'none'])
const APPLIES = Object.freeze(['insert', 'replace', 'append', 'document', 'none'])
const LABEL_MAX = 24
const PROMPT_MAX = 2000
const MAX_CUSTOM_COMMANDS = 40

/** 写回片段类指令（replace / insert / append）通用尾注：要求模型只输出正文，便于写回 */
const OUTPUT_ONLY_SUFFIX = '\n\n只输出改写后的正文，不要解释、不要加标题或代码围栏。'
/** 全文类指令尾注：回答是完整新文档，供 diff 预览逐块应用；禁止省略 */
const FULL_DOCUMENT_SUFFIX =
  '\n\n输出修改后的完整文档：从第一行到最后一行，未修改的部分必须原样保留；不要解释、不要省略、不要用「……其余不变」代替任何内容、不要加代码围栏。'

const BUILTIN_COMMANDS = Object.freeze([
  Object.freeze({
    id: 'builtin:polish',
    label: '润色选中内容',
    prompt: '润色下面的文字：保持原意与语气，改善表达与节奏，修正错别字与标点。' + OUTPUT_ONLY_SUFFIX,
    scope: 'selection',
    apply: 'replace',
    builtin: true,
  }),
  Object.freeze({
    id: 'builtin:continue',
    label: '续写',
    prompt:
      '基于当前文档，顺着思路继续写 2–3 段，保持人称、时态与文风一致；只写新增段落，不要重复已有内容。' +
      OUTPUT_ONLY_SUFFIX,
    scope: 'document',
    apply: 'append',
    builtin: true,
  }),
  Object.freeze({
    id: 'builtin:expand',
    label: '扩写选中内容',
    prompt: '把下面的内容扩写得更具体：补充细节、例子或论证，但不引入与原文无关的新话题。' + OUTPUT_ONLY_SUFFIX,
    scope: 'selection',
    apply: 'replace',
    builtin: true,
  }),
  Object.freeze({
    id: 'builtin:condense',
    label: '缩写选中内容',
    prompt: '把下面的内容压缩到大约一半篇幅，保留关键信息与逻辑顺序。' + OUTPUT_ONLY_SUFFIX,
    scope: 'selection',
    apply: 'replace',
    builtin: true,
  }),
  Object.freeze({
    id: 'builtin:translate-en',
    label: '译成英文',
    prompt: '把下面的中文翻译成自然、地道的英文，保留 Markdown 格式（标题、列表、链接、代码）。' + OUTPUT_ONLY_SUFFIX,
    scope: 'selection',
    apply: 'replace',
    builtin: true,
  }),
  Object.freeze({
    id: 'builtin:translate-zh',
    label: '译成中文',
    prompt: '把下面的英文翻译成通顺、自然的简体中文，保留 Markdown 格式（标题、列表、链接、代码），专有名词保留原文。' + OUTPUT_ONLY_SUFFIX,
    scope: 'selection',
    apply: 'replace',
    builtin: true,
  }),
  Object.freeze({
    id: 'builtin:fix-typo',
    label: '修正错别字',
    prompt:
      '逐行检查当前文档，只修正错别字、标点与明显语病；不要改写句式，不要增删内容，不要调整段落顺序。' +
      FULL_DOCUMENT_SUFFIX,
    scope: 'document',
    apply: 'document',
    builtin: true,
  }),
  Object.freeze({
    id: 'builtin:polish-all',
    label: '润色全文',
    prompt:
      '润色当前文档：改善表达与节奏，修正错别字与标点，保持原意、结构、标题层级与 Markdown 格式不变；不要合并或拆分段落。' +
      FULL_DOCUMENT_SUFFIX,
    scope: 'document',
    apply: 'document',
    builtin: true,
  }),
  Object.freeze({
    id: 'builtin:to-table',
    label: '整理为表格',
    prompt: '把下面的内容整理成 Markdown 表格：第一行为表头，之后每行一条；信息不足的单元格留空。' + OUTPUT_ONLY_SUFFIX,
    scope: 'selection',
    apply: 'replace',
    builtin: true,
  }),
  Object.freeze({
    id: 'builtin:summary',
    label: '总结当前文档',
    prompt: '总结当前文档：先一句话概括主题，再列出 3–6 条要点，最后给出待办或遗留问题（如有）。',
    scope: 'document',
    apply: 'none',
    builtin: true,
  }),
  Object.freeze({
    id: 'builtin:outline',
    label: '生成文档大纲',
    prompt: '根据当前文档内容生成一份层级大纲（Markdown 列表），指出结构上缺失或可以补充的章节。',
    scope: 'document',
    apply: 'none',
    builtin: true,
  }),
])

const BUILTIN_IDS = Object.freeze(BUILTIN_COMMANDS.map((command) => command.id))

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function clip(value, max) {
  const text = String(value ?? '').replace(/\r\n?/g, '\n')
  return text.length > max ? text.slice(0, max) : text
}

/** 清洗单条指令；不合法返回 null */
function sanitizeCommand(raw) {
  if (!isPlainObject(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!ID_PATTERN.test(id)) return null
  const label = clip(raw.label, LABEL_MAX).trim()
  if (!label) return null
  const prompt = clip(raw.prompt, PROMPT_MAX).trim()
  if (!prompt) return null
  const scope = SCOPES.includes(raw.scope) ? raw.scope : 'none'
  const apply = APPLIES.includes(raw.apply) ? raw.apply : 'none'
  return { id, label, prompt, scope, apply, builtin: false }
}

/**
 * 清洗自定义指令列表：去重（按 id）、剔除非法项、剔除占用 builtin: 前缀的项、上限 40。
 * 输入顺序即显示顺序。
 */
function sanitizeCustomCommands(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const result = []
  for (const raw of list) {
    if (result.length >= MAX_CUSTOM_COMMANDS) break
    const command = sanitizeCommand(raw)
    if (!command) continue
    if (command.id.startsWith(BUILTIN_PREFIX)) continue
    if (seen.has(command.id)) continue
    seen.add(command.id)
    result.push(command)
  }
  return result
}

/** 内置 + 自定义合并后的完整列表（自定义在前，便于用户优先看到自己的） */
function mergeCommands(customList) {
  return [...sanitizeCustomCommands(customList), ...BUILTIN_COMMANDS.map((command) => ({ ...command }))]
}

/** 按 id 查找；找不到返回 null */
function findCommand(list, id) {
  if (typeof id !== 'string') return null
  return (Array.isArray(list) ? list : []).find((command) => command && command.id === id) || null
}

/**
 * 解析指令的写回计划（纯函数）：「scope = 附带内容；apply = 回答去向」。
 *
 * - mode：'none'（仅对话，不写回）| 'replace' | 'insert' | 'append' | 'document'
 * - contextScope：实际附带的内容
 *   - document 模式强制附带整篇文档（scope 被覆盖，不再要求选区）
 *   - replace 模式：scope=document 附带整篇；scope=selection / none 一律附带选区（供改写）
 *   - insert / append：按 scope 附带；none 不附带
 *   - none：按 scope 附带
 * - requiresSelection / requiresDocument：执行该指令的前置条件
 *   - apply=replace 必须有选区（要替换的目标）
 *   - 写回类（apply ≠ none）必须有文档；附带选区 / 附带文档时同样需要对应内容
 * 返回的 ok/reason 即「当前文档状态下是否可用」，commandAvailability 直接复用它。
 *
 * @param {object|null} command
 * @param {{ hasSelection?: boolean, hasDocument?: boolean }} [state]
 * @returns {{ ok: boolean, reason?: string, mode: string, contextScope: 'selection'|'document'|'none', requiresSelection: boolean, requiresDocument: boolean }}
 */
function resolveEditPlan(command, { hasSelection = false, hasDocument = false } = {}) {
  if (!command || typeof command !== 'object') {
    return {
      ok: false,
      reason: '指令不存在',
      mode: 'none',
      contextScope: 'none',
      requiresSelection: false,
      requiresDocument: false,
    }
  }
  const apply = APPLIES.includes(command.apply) ? command.apply : 'none'
  const scope = SCOPES.includes(command.scope) ? command.scope : 'none'
  const mode = apply
  let contextScope
  if (apply === 'document') contextScope = 'document'
  else if (apply === 'replace') contextScope = scope === 'document' ? 'document' : 'selection'
  else contextScope = scope
  const requiresSelection = apply === 'replace' || contextScope === 'selection'
  const requiresDocument = apply !== 'none' || contextScope === 'document'
  let reason = ''
  if (requiresSelection && !hasSelection) reason = '先在编辑器中选中文字'
  else if (requiresDocument && !hasDocument) reason = '请先打开或新建一个文档'
  const plan = { mode, contextScope, requiresSelection, requiresDocument }
  return reason ? { ok: false, reason, ...plan } : { ok: true, ...plan }
}

/**
 * 判断指令在当前文档状态下是否可用。
 * @returns {{ ok: boolean, reason?: string }}
 */
function commandAvailability(command, { hasDocument = false, hasSelection = false } = {}) {
  const plan = resolveEditPlan(command, { hasDocument, hasSelection })
  return plan.ok ? { ok: true } : { ok: false, reason: plan.reason }
}

/**
 * 组装发送给模型的消息内容。
 * 选区 / 文档由调用方作为 context 附带；这里只负责把 prompt 和输出约束拼好：
 * - apply=document：追加「输出完整文档」约束（diff 预览需要完整新文）
 * - 其它写回类（replace / insert / append）：追加「只输出正文」约束
 * - apply=none：原样
 * 已含对应尾注的 prompt 不重复追加。
 */
function buildCommandPrompt(command, { applyMode } = {}) {
  const apply = APPLIES.includes(applyMode) ? applyMode : command?.apply || 'none'
  if (!command) return ''
  if (apply === 'none') return command.prompt
  const suffix = apply === 'document' ? FULL_DOCUMENT_SUFFIX : OUTPUT_ONLY_SUFFIX
  return command.prompt.endsWith(suffix) ? command.prompt : `${command.prompt}${suffix}`
}

/**
 * 把选区内容包成 user 消息正文；主进程会把 context 转成 instructions 里的 <当前文档> 块。
 * 这里把指令 prompt 作为用户消息，选区走 context（scope=selection 时由调用方传 selectionOnly）。
 */
function buildCommandUserText(command, { applyMode } = {}) {
  return buildCommandPrompt(command, { applyMode })
}

/** 导出：只导出自定义指令（内置指令随应用发布，不需要迁移） */
function serializeCommands(customList) {
  const list = sanitizeCustomCommands(customList).map(({ id, label, prompt, scope, apply }) => ({
    id,
    label,
    prompt,
    scope,
    apply,
  }))
  return JSON.stringify({ version: 1, commands: list }, null, 2)
}

/**
 * 导入：接受 serializeCommands 的输出，或直接是一个指令数组。
 * 返回 { ok, commands, skipped }：commands 为清洗后的合法指令，skipped 为被剔除的条数。
 */
function parseCommandsImport(text) {
  let raw = text
  if (typeof text === 'string') {
    try {
      raw = JSON.parse(text)
    } catch {
      return { ok: false, commands: [], skipped: 0, error: 'JSON 解析失败' }
    }
  }
  const list = Array.isArray(raw) ? raw : isPlainObject(raw) && Array.isArray(raw.commands) ? raw.commands : null
  if (!list) return { ok: false, commands: [], skipped: 0, error: '格式不正确：应为 { commands: [...] } 或指令数组' }
  const commands = sanitizeCustomCommands(list)
  return { ok: true, commands, skipped: list.length - commands.length }
}

/**
 * 把导入的指令合并进现有列表：同 id 覆盖（视为更新），其余追加；保持现有顺序在前。
 */
function mergeImported(existing, imported) {
  const base = sanitizeCustomCommands(existing)
  const incoming = sanitizeCustomCommands(imported)
  const byId = new Map(base.map((command) => [command.id, command]))
  for (const command of incoming) byId.set(command.id, command)
  const order = [...base.map((command) => command.id), ...incoming.map((command) => command.id)]
  const seen = new Set()
  const result = []
  for (const id of order) {
    if (seen.has(id)) continue
    seen.add(id)
    result.push(byId.get(id))
    if (result.length >= MAX_CUSTOM_COMMANDS) break
  }
  return result
}

/**
 * 从 AI 回答里剥掉常见的包装：首尾的 ```markdown 围栏、首尾空白。
 * 写回文档前调用，避免把围栏也插进正文。
 */
function stripAnswerWrapper(text) {
  let value = String(text ?? '').replace(/\r\n?/g, '\n').trim()
  const fenced = value.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n?```\s*$/)
  if (fenced) value = fenced[1].trim()
  return value
}

/**
 * 只剥掉「整体被 ``` 围栏包裹」的外壳，保留围栏内文本的首尾空白与换行。
 * 用于完整文档模式：首尾空行属于文档内容，不能像选区模式那样 trim。
 * 不带围栏时原样返回。
 */
function stripOuterFence(text) {
  const value = String(text ?? '').replace(/\r\n?/g, '\n')
  // 结束围栏前只吃掉一个换行（语法要求）；贪婪匹配到最后一个围栏，内容自带的围栏与尾随换行都保留
  const fenced = value.match(/^```[a-zA-Z0-9_-]*[ \t]*\n([\s\S]*)\n```\s*$/)
  return fenced ? fenced[1] : value
}

/** 去掉模型可能加的前言（"好的，以下是……："）与尾注（"希望对你有帮助"）的保守策略：仅在首行/末行明显是客套时 */
function stripAnswerChatter(text) {
  let value = stripAnswerWrapper(text)
  // 首行是简短的引导语（以冒号结尾且不含 Markdown 结构符）
  const lines = value.split('\n')
  if (lines.length > 1) {
    const first = lines[0].trim()
    if (
      first.length <= 40 &&
      /[：:]\s*$/.test(first) &&
      !/^#{1,6}\s/.test(first) &&
      !/^[-*>\d]/.test(first) &&
      /^(好的|以下是|这是|下面是| Sure|Here('s| is)|Below)/i.test(first)
    ) {
      lines.shift()
      while (lines.length && !lines[0].trim()) lines.shift()
    }
    const last = lines[lines.length - 1].trim()
    if (
      lines.length > 1 &&
      last.length <= 60 &&
      /^(希望|如果需要|如需|如有|以上|Note|Hope)/i.test(last) &&
      !/^#{1,6}\s/.test(last)
    ) {
      lines.pop()
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
    }
  }
  return lines.join('\n')
}

export {
  ID_PATTERN as COMMAND_ID_PATTERN,
  BUILTIN_PREFIX as COMMAND_BUILTIN_PREFIX,
  SCOPES as COMMAND_SCOPES,
  APPLIES as COMMAND_APPLIES,
  LABEL_MAX as COMMAND_LABEL_MAX,
  PROMPT_MAX as COMMAND_PROMPT_MAX,
  MAX_CUSTOM_COMMANDS,
  OUTPUT_ONLY_SUFFIX,
  FULL_DOCUMENT_SUFFIX,
  BUILTIN_COMMANDS,
  BUILTIN_IDS,
  sanitizeCommand,
  sanitizeCustomCommands,
  mergeCommands,
  findCommand,
  resolveEditPlan,
  commandAvailability,
  buildCommandPrompt,
  buildCommandUserText,
  serializeCommands,
  parseCommandsImport,
  mergeImported,
  stripAnswerWrapper,
  stripOuterFence,
  stripAnswerChatter,
}
