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
  sanitizeCommand,
  sanitizeCustomCommands,
  serializeCommands,
  stripAnswerChatter,
  stripAnswerWrapper,
  stripOuterFence,
} from '../src/renderer/js/ai-commands.js'

test('内置指令：id 唯一、字段合法、按去向附带对应输出约束', () => {
  assert.ok(BUILTIN_COMMANDS.length >= 10)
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

test('commandAvailability：scope 决定是否需要选区 / 文档', () => {
  const selection = { id: 's', label: 's', prompt: 'p', scope: 'selection', apply: 'replace' }
  const document_ = { id: 'd', label: 'd', prompt: 'p', scope: 'document', apply: 'none' }
  const none = { id: 'n', label: 'n', prompt: 'p', scope: 'none', apply: 'none' }

  assert.equal(commandAvailability(selection, { hasSelection: false }).ok, false)
  assert.match(commandAvailability(selection, { hasSelection: false }).reason, /选中/)
  assert.equal(commandAvailability(selection, { hasSelection: true }).ok, true)
  assert.equal(commandAvailability(document_, { hasDocument: false }).ok, false)
  assert.equal(commandAvailability(document_, { hasDocument: true }).ok, true)
  assert.equal(commandAvailability(none, {}).ok, true)
  assert.equal(commandAvailability(null).ok, false)
})

test('buildCommandPrompt：apply 为 none 时原样；否则确保带「只输出正文」且不重复追加', () => {
  const plain = { id: 'x', label: 'x', prompt: '续写这段。', apply: 'insert' }
  const withSuffix = buildCommandPrompt(plain)
  assert.ok(withSuffix.endsWith('只输出改写后的正文，不要解释、不要加标题或代码围栏。'))
  assert.equal(withSuffix.split('只输出改写后的正文').length - 1, 1)
  // 内置指令已经带后缀，不应重复
  const builtin = findCommand(BUILTIN_COMMANDS, 'builtin:polish')
  assert.equal(buildCommandPrompt(builtin), builtin.prompt)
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
