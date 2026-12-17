/**
 * AI 指令（渲染层纯函数）单元测试：
 * 内置指令完整性、自定义指令清洗、导入导出、回答包装剥离。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  BUILTIN_COMMANDS,
  BUILTIN_IDS,
  COMMAND_APPLIES,
  COMMAND_SCOPES,
  MAX_CUSTOM_COMMANDS,
  buildCommandPrompt,
  commandAvailability,
  findCommand,
  mergeCommands,
  mergeImported,
  parseCommandsImport,
  resolveEditPlan,
  sanitizeCommand,
  sanitizeCustomCommands,
  serializeCommands,
  stripAnswerChatter,
  stripAnswerWrapper,
  stripOuterFence,
} from '../src/renderer/js/ai-commands.js'

test('内置指令：11 条、id 唯一、字段合法、按去向附带对应输出约束', () => {
  assert.equal(BUILTIN_COMMANDS.length, 11, '内置指令固定 11 条')
  assert.equal(new Set(BUILTIN_IDS).size, BUILTIN_COMMANDS.length)
  for (const command of BUILTIN_COMMANDS) {
    assert.ok(command.id.startsWith('builtin:'), command.id)
    assert.ok(COMMAND_SCOPES.includes(command.scope), `${command.id} scope`)
    assert.ok(COMMAND_APPLIES.includes(command.apply), `${command.id} apply`)
    assert.equal(command.builtin, true)
    assert.ok(command.prompt.length > 0)
    if (command.apply === 'replace' || command.apply === 'insert' || command.apply === 'append') {
      assert.ok(command.prompt.includes('只输出改写后的正文'), `${command.id} 应约束只输出正文`)
    }
    if (command.apply === 'document') {
      assert.ok(command.prompt.includes('完整文档'), `${command.id} 应约束输出完整文档`)
      assert.equal(command.scope, 'document', `${command.id} 全文类指令应附带文档`)
    }
  }
  // 全文修正错别字 / 润色全文走 diff 预览
  const fixTypo = BUILTIN_COMMANDS.find((command) => command.id === 'builtin:fix-typo')
  const polishAll = BUILTIN_COMMANDS.find((command) => command.id === 'builtin:polish-all')
  assert.equal(fixTypo.apply, 'document')
  assert.equal(polishAll.apply, 'document')
})

test('内置指令写回语义：continue=document+append、to-table=selection+replace，其余不变', () => {
  const byId = Object.fromEntries(BUILTIN_COMMANDS.map((command) => [command.id, command]))
  // 续写：回答是续写片段 → 追加到文末（旧版 document+insert 会用片段替换整篇，属错配）
  assert.equal(byId['builtin:continue'].scope, 'document')
  assert.equal(byId['builtin:continue'].apply, 'append')
  assert.match(byId['builtin:continue'].prompt, /当前文档/, '续写应基于当前文档')
  assert.match(byId['builtin:continue'].prompt, /只输出改写后的正文/)
  // 整理为表格：回答是表格正文 → 替换选中的原文（旧版 insert 会把表格插到选区末尾）
  assert.equal(byId['builtin:to-table'].scope, 'selection')
  assert.equal(byId['builtin:to-table'].apply, 'replace')
  assert.match(byId['builtin:to-table'].prompt, /只输出改写后的正文/)
  // 选区改写类：selection + replace
  for (const id of ['builtin:polish', 'builtin:expand', 'builtin:condense', 'builtin:translate-en', 'builtin:translate-zh']) {
    assert.equal(byId[id].scope, 'selection', `${id} scope`)
    assert.equal(byId[id].apply, 'replace', `${id} apply`)
  }
  // 全文类：document + document；总结 / 大纲：document + none
  assert.equal(byId['builtin:fix-typo'].scope, 'document')
  assert.equal(byId['builtin:fix-typo'].apply, 'document')
  assert.equal(byId['builtin:polish-all'].scope, 'document')
  assert.equal(byId['builtin:polish-all'].apply, 'document')
  for (const id of ['builtin:summary', 'builtin:outline']) {
    assert.equal(byId[id].scope, 'document', `${id} scope`)
    assert.equal(byId[id].apply, 'none', `${id} apply`)
    assert.ok(!byId[id].prompt.includes('只输出改写后的正文'), `${id} 仅回答不加写回尾注`)
    assert.ok(!byId[id].prompt.includes('完整文档'), `${id} 仅回答不加全文尾注`)
  }
})

test('sanitizeCommand：合法输入保留，非法字段回落或整条拒绝', () => {
  const ok = sanitizeCommand({
    id: ' my-cmd ',
    label: '我的指令',
    prompt: '做点什么',
    scope: 'selection',
    apply: 'replace',
    builtin: true,
  })
  assert.deepEqual(ok, {
    id: 'my-cmd',
    label: '我的指令',
    prompt: '做点什么',
    scope: 'selection',
    apply: 'replace',
    builtin: false,
  })

  assert.equal(sanitizeCommand(null), null)
  assert.equal(sanitizeCommand('x'), null)
  assert.equal(sanitizeCommand({ id: 'has space', label: 'a', prompt: 'b' }), null)
  assert.equal(sanitizeCommand({ id: 'a'.repeat(41), label: 'a', prompt: 'b' }), null)
  assert.equal(sanitizeCommand({ id: 'ok', label: '   ', prompt: 'b' }), null)
  assert.equal(sanitizeCommand({ id: 'ok', label: 'a', prompt: '' }), null)

  // 非法枚举回落 none；超长被截断
  const fallback = sanitizeCommand({ id: 'ok', label: 'x'.repeat(50), prompt: 'p'.repeat(5000), scope: 'weird', apply: 'weird' })
  assert.equal(fallback.scope, 'none')
  assert.equal(fallback.apply, 'none')
  assert.equal(fallback.label.length, 24)
  assert.equal(fallback.prompt.length, 2000)
  // CRLF 归一为 LF
  assert.equal(sanitizeCommand({ id: 'crlf', label: 'a', prompt: 'a\r\nb\rc' }).prompt, 'a\nb\nc')
})

test('sanitizeCustomCommands：去重、剔除 builtin: 前缀、非数组回落空、上限 40', () => {
  const input = [
    { id: 'a', label: 'A', prompt: 'pa' },
    { id: 'a', label: 'A2', prompt: 'pa2' },
    { id: 'builtin:polish', label: '伪装内置', prompt: 'x' },
    { id: 'bad id', label: 'bad', prompt: 'x' },
    null,
    { id: 'b', label: 'B', prompt: 'pb' },
  ]
  const result = sanitizeCustomCommands(input)
  assert.deepEqual(
    result.map((command) => command.id),
    ['a', 'b']
  )
  // 同 id 保留第一条
  assert.equal(result[0].label, 'A')
  assert.deepEqual(sanitizeCustomCommands(null), [])
  assert.deepEqual(sanitizeCustomCommands('nope'), [])

  const many = Array.from({ length: 60 }, (_, index) => ({ id: `c${index}`, label: `C${index}`, prompt: 'p' }))
  assert.equal(sanitizeCustomCommands(many).length, MAX_CUSTOM_COMMANDS)
})

test('mergeCommands / findCommand：自定义在前，内置在后，按 id 查找', () => {
  const merged = mergeCommands([{ id: 'mine', label: '我的', prompt: 'p' }])
  assert.equal(merged[0].id, 'mine')
  assert.equal(merged[0].builtin, false)
  assert.equal(merged.length, 1 + BUILTIN_COMMANDS.length)
  assert.equal(merged[merged.length - 1].id, BUILTIN_COMMANDS[BUILTIN_COMMANDS.length - 1].id)
  // 返回副本，不污染冻结的内置对象
  merged[1].label = 'mutated'
  assert.notEqual(BUILTIN_COMMANDS[0].label, 'mutated')

  assert.equal(findCommand(merged, 'builtin:polish').id, 'builtin:polish')
  assert.equal(findCommand(merged, 'mine').id, 'mine')
  assert.equal(findCommand(merged, 'nope'), null)
  assert.equal(findCommand(merged, undefined), null)
  assert.equal(findCommand(null, 'x'), null)
})

/** 只保留写回计划字段，便于断言映射（ok/reason 另测） */
function planOf(scope, apply, state = { hasSelection: true, hasDocument: true }) {
  const plan = resolveEditPlan({ id: 'x', label: 'x', prompt: 'p', scope, apply }, state)
  return {
    mode: plan.mode,
    contextScope: plan.contextScope,
    requiresSelection: plan.requiresSelection,
    requiresDocument: plan.requiresDocument,
  }
}

test('resolveEditPlan：scope=附带内容、apply=回答去向，各组合映射正确', () => {
  // apply=none：仅对话，不写回；上下文按 scope
  assert.deepEqual(planOf('selection', 'none'), { mode: 'none', contextScope: 'selection', requiresSelection: true, requiresDocument: false })
  assert.deepEqual(planOf('document', 'none'), { mode: 'none', contextScope: 'document', requiresSelection: false, requiresDocument: true })
  assert.deepEqual(planOf('none', 'none'), { mode: 'none', contextScope: 'none', requiresSelection: false, requiresDocument: false })

  // apply=replace：替换选区；scope=selection→选区，scope=document→整篇，scope=none→强制选区
  assert.deepEqual(planOf('selection', 'replace'), { mode: 'replace', contextScope: 'selection', requiresSelection: true, requiresDocument: true })
  assert.deepEqual(planOf('document', 'replace'), { mode: 'replace', contextScope: 'document', requiresSelection: true, requiresDocument: true })
  assert.deepEqual(planOf('none', 'replace'), { mode: 'replace', contextScope: 'selection', requiresSelection: true, requiresDocument: true })

  // apply=insert：插入到光标；上下文按 scope；diff 以整篇为原文 → 必须写回文档
  assert.deepEqual(planOf('selection', 'insert'), { mode: 'insert', contextScope: 'selection', requiresSelection: true, requiresDocument: true })
  assert.deepEqual(planOf('document', 'insert'), { mode: 'insert', contextScope: 'document', requiresSelection: false, requiresDocument: true })
  assert.deepEqual(planOf('none', 'insert'), { mode: 'insert', contextScope: 'none', requiresSelection: false, requiresDocument: true })

  // apply=append：追加到文末；上下文按 scope
  assert.deepEqual(planOf('selection', 'append'), { mode: 'append', contextScope: 'selection', requiresSelection: true, requiresDocument: true })
  assert.deepEqual(planOf('document', 'append'), { mode: 'append', contextScope: 'document', requiresSelection: false, requiresDocument: true })
  assert.deepEqual(planOf('none', 'append'), { mode: 'append', contextScope: 'none', requiresSelection: false, requiresDocument: true })

  // apply=document：回答是完整新文，上下文强制整篇（scope 被覆盖）；整篇替换
  for (const scope of ['selection', 'document', 'none']) {
    assert.deepEqual(planOf(scope, 'document'), { mode: 'document', contextScope: 'document', requiresSelection: false, requiresDocument: true })
  }

  // 非法枚举回落 none；指令缺失
  assert.deepEqual(planOf('weird', 'weird'), { mode: 'none', contextScope: 'none', requiresSelection: false, requiresDocument: false })
  const missing = resolveEditPlan(null)
  assert.equal(missing.ok, false)
  assert.equal(missing.reason, '指令不存在')
  assert.equal(missing.mode, 'none')
})

test('commandAvailability：apply=replace 需选区、写回类需文档、scope=selection 仍需选区', () => {
  const cmd = (scope, apply) => ({ id: 'x', label: 'x', prompt: 'p', scope, apply })

  // 选区润色（selection+replace）：选区与文档缺一不可
  const polish = cmd('selection', 'replace')
  assert.equal(commandAvailability(polish, { hasSelection: false, hasDocument: true }).ok, false)
  assert.match(commandAvailability(polish, { hasSelection: false, hasDocument: true }).reason, /选中/)
  assert.equal(commandAvailability(polish, { hasSelection: true, hasDocument: false }).ok, false)
  assert.match(commandAvailability(polish, { hasSelection: true, hasDocument: false }).reason, /文档/)
  assert.equal(commandAvailability(polish, { hasSelection: true, hasDocument: true }).ok, true)

  // document+replace：上下文带整篇，但 replace 仍必须有选区
  const replaceDoc = cmd('document', 'replace')
  assert.equal(commandAvailability(replaceDoc, { hasSelection: false, hasDocument: true }).ok, false)
  assert.match(commandAvailability(replaceDoc, { hasSelection: false, hasDocument: true }).reason, /选中/)
  assert.equal(commandAvailability(replaceDoc, { hasSelection: true, hasDocument: true }).ok, true)

  // 续写（document+append）：无需选区，但写回需要文档
  const cont = cmd('document', 'append')
  assert.equal(commandAvailability(cont, { hasDocument: false }).ok, false)
  assert.match(commandAvailability(cont, { hasDocument: false }).reason, /文档/)
  assert.equal(commandAvailability(cont, { hasDocument: true }).ok, true)
  assert.equal(commandAvailability(cont, { hasSelection: false, hasDocument: true }).ok, true)

  // append/insert + scope=selection：仍需选区（附带内容要用）
  for (const apply of ['append', 'insert']) {
    assert.equal(commandAvailability(cmd('selection', apply), { hasSelection: false, hasDocument: true }).ok, false)
    assert.equal(commandAvailability(cmd('selection', apply), { hasSelection: true, hasDocument: true }).ok, true)
  }
  // insert + scope=none：只需文档
  assert.equal(commandAvailability(cmd('none', 'insert'), { hasDocument: false }).ok, false)
  assert.equal(commandAvailability(cmd('none', 'insert'), { hasDocument: true }).ok, true)

  // apply=document + scope=selection：上下文强制整篇，不再要求选区
  assert.equal(commandAvailability(cmd('selection', 'document'), { hasSelection: false, hasDocument: true }).ok, true)
  assert.equal(commandAvailability(cmd('selection', 'document'), { hasSelection: false, hasDocument: false }).ok, false)

  // 仅回答类：scope 决定需要什么；scope=none 无前置条件
  assert.equal(commandAvailability(cmd('selection', 'none'), { hasSelection: false }).ok, false)
  assert.match(commandAvailability(cmd('selection', 'none'), { hasSelection: false }).reason, /选中/)
  assert.equal(commandAvailability(cmd('document', 'none'), { hasDocument: false }).ok, false)
  assert.equal(commandAvailability(cmd('document', 'none'), { hasDocument: true }).ok, true)
  assert.equal(commandAvailability(cmd('none', 'none'), {}).ok, true)
  assert.equal(commandAvailability(null).ok, false)
})

test('buildCommandPrompt：apply 为 none 时原样；否则确保带「只输出正文」且不重复追加', () => {
  const plain = { id: 'x', label: 'x', prompt: '续写这段。', apply: 'insert' }
  const withSuffix = buildCommandPrompt(plain)
  assert.ok(withSuffix.endsWith('只输出改写后的正文，不要解释、不要加标题或代码围栏。'))
  assert.equal(withSuffix.split('只输出改写后的正文').length - 1, 1)
  // append 与 insert / replace 同属「回答是片段」→ 同样追加只输出正文尾注
  const append = buildCommandPrompt({ ...plain, apply: 'append' })
  assert.ok(append.endsWith('只输出改写后的正文，不要解释、不要加标题或代码围栏。'))
  assert.equal(append.split('只输出改写后的正文').length - 1, 1)
  // 内置指令已经带后缀，不应重复
  const builtin = findCommand(BUILTIN_COMMANDS, 'builtin:polish')
  assert.equal(buildCommandPrompt(builtin), builtin.prompt)
  // 续写（append）内置已带尾注，不重复
  const continueCmd = findCommand(BUILTIN_COMMANDS, 'builtin:continue')
  assert.equal(buildCommandPrompt(continueCmd), continueCmd.prompt)
  // apply=none 不加后缀
  assert.equal(buildCommandPrompt({ ...plain, apply: 'none' }), '续写这段。')
  // applyMode 覆盖
  assert.equal(buildCommandPrompt(plain, { applyMode: 'none' }), '续写这段。')
  assert.ok(buildCommandPrompt({ ...plain, apply: 'none' }, { applyMode: 'replace' }).includes('只输出改写后的正文'))
  // apply=document：追加「完整文档」约束而不是「只输出正文」
  const doc = { id: 'd', label: 'd', prompt: '润色全文。', apply: 'document' }
  const docPrompt = buildCommandPrompt(doc)
  assert.ok(docPrompt.includes('完整文档') && !docPrompt.includes('只输出改写后的正文'))
  assert.equal(buildCommandPrompt(doc).split('完整文档').length - 1, 1)
  assert.equal(buildCommandPrompt(null), '')
})

test('serializeCommands / parseCommandsImport / mergeImported：导出只含自定义、导入清洗并按 id 覆盖', () => {
  const custom = [
    { id: 'a', label: 'A', prompt: 'pa', scope: 'selection', apply: 'replace' },
    { id: 'b', label: 'B', prompt: 'pb' },
  ]
  const exported = serializeCommands(custom)
  const parsed = JSON.parse(exported)
  assert.equal(parsed.version, 1)
  assert.deepEqual(
    parsed.commands.map((command) => command.id),
    ['a', 'b']
  )
  assert.equal(Object.prototype.hasOwnProperty.call(parsed.commands[0], 'builtin'), false)

  const imported = parseCommandsImport(exported)
  assert.equal(imported.ok, true)
  assert.equal(imported.skipped, 0)
  assert.deepEqual(
    imported.commands.map((command) => command.id),
    ['a', 'b']
  )

  // 直接给数组也接受；非法项计入 skipped
  const arrayImport = parseCommandsImport('[{"id":"z","label":"Z","prompt":"pz"},{"id":"bad id","label":"x","prompt":"y"}]')
  assert.equal(arrayImport.ok, true)
  assert.equal(arrayImport.skipped, 1)
  assert.equal(arrayImport.commands[0].id, 'z')

  // 坏 JSON / 坏结构
  assert.equal(parseCommandsImport('{not json').ok, false)
  assert.equal(parseCommandsImport('{"foo":1}').ok, false)
  assert.equal(parseCommandsImport(null).ok, false)

  // 合并：同 id 覆盖，新 id 追加，保持现有顺序
  const merged = mergeImported(
    [
      { id: 'a', label: '旧 A', prompt: 'old' },
      { id: 'b', label: 'B', prompt: 'pb' },
    ],
    [
      { id: 'a', label: '新 A', prompt: 'new' },
      { id: 'c', label: 'C', prompt: 'pc' },
    ]
  )
  assert.deepEqual(
    merged.map((command) => command.id),
    ['a', 'b', 'c']
  )
  assert.equal(merged[0].label, '新 A')
})

test('stripAnswerWrapper：剥掉整体 ``` 围栏与首尾空白', () => {
  assert.equal(stripAnswerWrapper('  \n```markdown\n# 标题\n正文\n```\n '), '# 标题\n正文')
  assert.equal(stripAnswerWrapper('```\n纯文本\n```'), '纯文本')
  // 正文内部的围栏不碰
  assert.equal(stripAnswerWrapper('前文\n```js\ncode\n```\n后文'), '前文\n```js\ncode\n```\n后文')
  assert.equal(stripAnswerWrapper(''), '')
  assert.equal(stripAnswerWrapper(null), '')
  assert.equal(stripAnswerWrapper('a\r\nb'), 'a\nb')
})

test('stripAnswerChatter：去掉明显的客套首行 / 尾句，保留正常内容', () => {
  assert.equal(
    stripAnswerChatter('好的，以下是润色后的版本：\n\n这是正文。\n\n希望对你有帮助！'),
    '这是正文。'
  )
  assert.equal(stripAnswerChatter('Here is the rewritten text:\nBody line.\nHope this helps.'), 'Body line.')
  // 普通正文（不以客套开头）不应被裁掉
  assert.equal(stripAnswerChatter('## 标题\n正文：带冒号'), '## 标题\n正文：带冒号')
  // 以列表/标题开头不算客套
  assert.equal(stripAnswerChatter('- 好的：项\n正文'), '- 好的：项\n正文')
  // 单行内容不动
  assert.equal(stripAnswerChatter('好的，如下：'), '好的，如下：')
})

test('stripOuterFence：只剥整体围栏，保留内容首尾空白（完整文档模式）', () => {
  // 按 CommonMark 语义：结束围栏前的一个换行属于语法，不吃进内容；其余空白保留
  assert.equal(stripOuterFence('```markdown\n\n# 标题\n\n正文\n\n\n```\n'), '\n# 标题\n\n正文\n\n')
  assert.equal(stripOuterFence('# 标题\n正文\n'), '# 标题\n正文\n')
  // 正文内部的围栏不碰
  assert.equal(stripOuterFence('前文\n```js\ncode\n```\n后文'), '前文\n```js\ncode\n```\n后文')
  // CRLF 归一后再剥围栏
  assert.equal(stripOuterFence('```\r\na\r\n```\r\n'), 'a')
  assert.equal(stripOuterFence(''), '')
  assert.equal(stripOuterFence(null), '')
})
