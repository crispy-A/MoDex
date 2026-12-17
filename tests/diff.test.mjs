/**
 * 行级 diff 单元测试：
 * - 不变量：对原文应用全部 hunk 必须得到修改后全文（applyHunks）
 * - hunk 拆分：相邻变更之间有相同行即拆为两处；上下文只用于显示、不进入替换区
 * - 边界：空文档、CRLF、超限退化、大段中间段的整段替换回退
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { diffLines, splitLines, editScript, groupHunks, DEFAULT_MAX_LINES, CONTEXT } from '../src/renderer/js/diff.js'
import {
  DEFAULT_REVIEW_LINES,
  EMPTY_REPLY_MESSAGE,
  INCOMPLETE_WRITEBACK_MESSAGE,
  TRUNCATED_WARNING,
  appendDocument,
  applyHunks,
  buildEditSettlement,
  composeEditedText,
  insertDocument,
  looksTruncated,
  resolveReviewOutcome,
} from '../src/renderer/js/ai-apply.js'

/** 对每个用例断言：diff 非空且「应用全部 hunk」还原出 modified */
const roundTripCases = {
  单行替换: ['# 标题\n\n第一段。\n\n第二段。\n', '# 标题\n\n第一段改。\n\n第二段。\n'],
  多处修改: ['a\nb\nc\nd\ne\nf\ng\n', 'a\nB\nc\nd\nE\nf\ng\n'],
  新增段落: ['一\n二\n', '一\n\n新段落 A\n新段落 B\n\n二\n'],
  新增空行: ['a\nb\n', 'a\n\nb\n'],
  首行空行: ['# 标题\n正文\n', '\n# 标题\n正文\n'],
  删除段落: ['一\n\n要删的\n\n二\n', '一\n\n二\n'],
  首行变更: ['旧标题\n正文\n', '新标题\n正文\n'],
  尾行变更: ['正文\n旧结尾\n', '正文\n新结尾\n'],
  空到有: ['', ' hello\nworld\n'],
  有到空: [' hello\nworld\n', ''],
  块移动: ['A\nB\nC\nD\n', 'C\nD\nA\nB\n'],
  CRLF: ['a\r\nb\r\n', 'a\r\nB\r\n'],
  中间段超限回退: [Array.from({ length: 2000 }, (_, i) => `旧 ${i}`).join('\n'), Array.from({ length: 2000 }, (_, i) => `新 ${i}`).join('\n')],
}

test('diffLines：应用全部 hunk 必须还原出修改后全文', () => {
  for (const [name, [original, modified]] of Object.entries(roundTripCases)) {
    const diff = diffLines(original, modified)
    assert.ok(diff, `${name}: diff 不应为 null`)
    if (original !== modified) assert.ok(diff.hunks.length > 0, `${name}: 应至少有 1 个 hunk`)
    assert.equal(applyHunks(original, diff.hunks), modified, `${name}: 应用全部 hunk 后应等于修改后全文`)
  }
})

test('diffLines：两文本相同时返回空 hunk', () => {
  const diff = diffLines('x\ny\n', 'x\ny\n')
  assert.deepEqual(diff.hunks, [])
  assert.deepEqual(diff.stats, { added: 0, removed: 0, unchanged: 3 })
})

test('diffLines：相邻变更之间有相同行即拆为多个 hunk，便于逐处勾选', () => {
  const diff = diffLines('a\nb\nc\nd\ne\nf\ng\n', 'a\nB\nc\nd\nE\nf\ng\n')
  assert.equal(diff.hunks.length, 2)
  assert.deepEqual(
    diff.hunks.map((h) => [h.oldStart, h.oldEnd, h.newText]),
    [[1, 2, 'B'], [4, 5, 'E']]
  )
  // 上下文只用于显示：newText 只含新增行
  for (const hunk of diff.hunks) {
    assert.equal(hunk.newLines, hunk.added)
    assert.ok(hunk.lines.some((line) => line.type === 'context'))
  }
  // 原文以 \n 结尾 => splitLines 得到 8 行（含末尾空行），改 2 行剩 6 行相同
  assert.deepEqual(diff.stats, { added: 2, removed: 2, unchanged: 6 })
})

test('diffLines：纯新增的 hunk oldStart === oldEnd（插入点），newText 为新增内容', () => {  const diff = diffLines('一\n二\n', '一\n\n新段落 A\n新段落 B\n\n二\n')
  assert.equal(diff.hunks.length, 1)
  const [hunk] = diff.hunks
  assert.equal(hunk.oldStart, hunk.oldEnd)
  assert.equal(hunk.removed, 0)
  assert.equal(hunk.newText, '\n新段落 A\n新段落 B\n')
})

test('diffLines：纯删除的 hunk newText 为空串', () => {
  const diff = diffLines('一\n\n要删的\n\n二\n', '一\n\n二\n')
  const [hunk] = diff.hunks
  assert.equal(hunk.added, 0)
  assert.equal(hunk.newText, '')
  assert.equal(applyHunks('一\n\n要删的\n\n二\n', [hunk]), '一\n\n二\n')
})

test('diffLines：每个 hunk 的上下文不超过 CONTEXT 行且不越过相邻变更', () => {
  const original = Array.from({ length: 30 }, (_, i) => `行${i}`).join('\n')
  const modified = original.replace('行5', '改5').replace('行20', '改20')
  const diff = diffLines(original, modified)
  assert.equal(diff.hunks.length, 2)
  for (const hunk of diff.hunks) {
    const contextBefore = hunk.lines.findIndex((line) => line.type !== 'context')
    assert.ok(contextBefore >= 0 && contextBefore <= CONTEXT)
    const lastChange = hunk.lines.map((line) => line.type).lastIndexOf('add') >= 0
      ? hunk.lines.map((line) => line.type).lastIndexOf('add')
      : hunk.lines.map((line) => line.type).lastIndexOf('remove')
    assert.ok(hunk.lines.length - 1 - lastChange <= CONTEXT)
  }
})

test('diffLines：超过 maxLines 返回 null（调用方退化为整段替换）', () => {
  const big = Array.from({ length: DEFAULT_MAX_LINES + 1 }, (_, i) => String(i)).join('\n')
  assert.equal(diffLines(big, big + '\nx'), null)
  assert.equal(diffLines(big, big + '\nx', { maxLines: DEFAULT_MAX_LINES + 5 }).hunks.length, 1)
})

test('splitLines / editScript：空串视为 1 个空行；公共前后缀剥离后中间段正确', () => {
  assert.deepEqual(splitLines(''), [''])
  assert.deepEqual(splitLines('a\nb'), ['a', 'b'])
  const ops = editScript(['a', 'b', 'c'], ['a', 'x', 'c'])
  assert.deepEqual(ops.map((op) => op.type), ['same', 'del', 'add', 'same'])
  // LCS 在相等时优先 del，因此 add 发生在 del 之后：aIndex 是原第 2 行之前（插入点）
  const add = ops.find((op) => op.type === 'add')
  assert.equal(add.aIndex, 2)
  assert.equal(ops.find((op) => op.type === 'del').aIndex, 1)
})

test('groupHunks：先 add 后 del 的替换块，oldStart/oldEnd 覆盖被替换行', () => {
  const ops = [
    { type: 'same', aIndex: 0, bIndex: 0 },
    { type: 'add', aIndex: 1, bIndex: 1 },
    { type: 'del', aIndex: 1 },
    { type: 'same', aIndex: 2, bIndex: 2 },
  ]
  const { hunks, stats } = groupHunks(ops, ['a', 'old', 'c'], ['a', 'new', 'c'])
  assert.equal(hunks.length, 1)
  assert.deepEqual([hunks[0].oldStart, hunks[0].oldEnd, hunks[0].newText], [1, 2, 'new'])
  assert.deepEqual(stats, { added: 1, removed: 1, unchanged: 2 })
})

test('applyHunks：只应用部分 hunk、且从后往前应用不互相干扰', () => {
  const original = 'a\nb\nc\nd\ne\nf\ng\n'
  const diff = diffLines(original, 'a\nB\nc\nd\nE\nf\ng\n')
  const onlySecond = applyHunks(original, [diff.hunks[1]])
  assert.equal(onlySecond, 'a\nb\nc\nd\nE\nf\ng\n')
  const onlyFirst = applyHunks(original, [diff.hunks[0]])
  assert.equal(onlyFirst, 'a\nB\nc\nd\ne\nf\ng\n')
})

test('applyHunks：用户编辑过的 newText 直接替换（不再 diff）', () => {
  const original = '一\n二\n三\n'
  const diff = diffLines(original, '一\n贰\n三\n')
  const edited = [{ ...diff.hunks[0], newText: '二（改）\n额外一行' }]
  assert.equal(applyHunks(original, edited), '一\n二（改）\n额外一行\n三\n')
})

test('applyHunks：只新增一个空行的 hunk（newText 为空串但 added=1）不能当成纯删除', () => {
  const original = 'a\nb\n'
  const modified = 'a\n\nb\n'
  const diff = diffLines(original, modified)
  assert.equal(diff.hunks.length, 1)
  assert.equal(diff.hunks[0].added, 1)
  assert.equal(diff.hunks[0].removed, 0)
  // 只新增一个空行时 newText 也是 ''，必须结合 added 判断，否则插入空行会被静默丢弃
  assert.equal(diff.hunks[0].newText, '')
  assert.equal(applyHunks(original, diff.hunks), modified)
  // 纯删除（added=0）newText 为空 → 删除该行
  const removal = diffLines('a\nb\nc\n', 'a\nc\n').hunks[0]
  assert.equal(removal.added, 0)
  assert.equal(applyHunks('a\nb\nc\n', [removal]), 'a\nc\n')
  // 手工构造且没有 added 字段：保持旧行为（newText 为空视为纯删除替换）
  assert.equal(applyHunks(original, [{ oldStart: 1, oldEnd: 2, newText: '' }]), 'a\n')
})

test('looksTruncated：新文远短于原文且含省略模式才告警', () => {
  assert.equal(looksTruncated('一二三四五六七八九十', '一……'), true)
  assert.equal(looksTruncated('一二三四五六七八九十', '一二三四五六七八九十'), false)
  // 短但没有省略模式：不告警（可能就是大幅删减）
  assert.equal(looksTruncated('一二三四五六七八九十', '一二三'), false)
  // 有省略号但长度相当（如引用了含省略号的原文）：不告警
  assert.equal(looksTruncated('一二三四五六七八九十', '一二三四五六……'), false)
})

// ---------------------------------------------------------------------------
// 写回辅助（ai-apply.js）：续写 / 插入合成、空回答拒绝、长文状态判定、incomplete 结算
// ---------------------------------------------------------------------------

test('appendDocument：按原文结尾补分隔符，不改动原文字节；空原文直接返回回答', () => {
  // 空原文：直接返回回答
  assert.equal(appendDocument('', '续写内容'), '续写内容')
  assert.equal(appendDocument('', ''), '')
  // 原文本就以空行结尾（\n\n）：直接拼接
  assert.equal(appendDocument('第一段。\n\n', '第二段。'), '第一段。\n\n第二段。')
  // 原文以单个换行结尾：补一个换行，空出一行
  assert.equal(appendDocument('第一段。\n', '第二段。'), '第一段。\n\n第二段。')
  // 原文不以换行结尾：补 \n\n
  assert.equal(appendDocument('第一段。', '第二段。'), '第一段。\n\n第二段。')
  // 多段回答原样追加；原文已有多个换行 / CRLF 时原样保留（不改写原文字节）
  assert.equal(appendDocument('A\n\n\n', 'B\n\nC'), 'A\n\n\nB\n\nC')
  assert.equal(appendDocument('A\r\n', 'B'), 'A\r\n\nB')
  // 回答为空：原文不变
  assert.equal(appendDocument('原文', ''), '原文')
  assert.equal(appendDocument('原文', null), '原文')
})

test('insertDocument：插入到指定位置，位置 clamp 到 [0, len]', () => {
  assert.equal(insertDocument('第一段。第二段。', 4, '插入'), '第一段。插入第二段。')
  assert.equal(insertDocument('abc', 0, 'X'), 'Xabc')
  assert.equal(insertDocument('abc', 3, 'X'), 'abcX')
  // clamp：负值 → 0；超长 → 文末
  assert.equal(insertDocument('abc', -5, 'X'), 'Xabc')
  assert.equal(insertDocument('abc', 99, 'X'), 'abcX')
  // 小数按下标向下取整；非数字 / 非有限值兜底到文末
  assert.equal(insertDocument('abc', 1.9, 'X'), 'aXbc')
  assert.equal(insertDocument('abc', 'nope', 'X'), 'abcX')
  assert.equal(insertDocument('abc', undefined, 'X'), 'abcX')
  // 空原文 / 空回答
  assert.equal(insertDocument('', 0, 'X'), 'X')
  assert.equal(insertDocument('', 10, 'X'), 'X')
  assert.equal(insertDocument('abc', 1, ''), 'abc')
  // 不改写原文字节（CRLF 保留）
  assert.equal(insertDocument('a\r\nb', 1, 'X'), 'aX\r\nb')
})

test('composeEditedText：按去向合成修改文本；空回答一律拒绝（含 document 清空原文）', () => {
  // replace：回答即选区新文本
  assert.deepEqual(composeEditedText({ mode: 'replace', original: '旧文', reply: '新文' }), { ok: true, modified: '新文' })
  // append：追加到文末
  assert.deepEqual(composeEditedText({ mode: 'append', original: '旧文', reply: '续写' }), { ok: true, modified: '旧文\n\n续写' })
  // insert：插入到 position
  assert.deepEqual(composeEditedText({ mode: 'insert', original: 'ABCD', position: 2, reply: 'XY' }), { ok: true, modified: 'ABXYCD' })
  // document：回答即完整新文（保留首尾空白，与 stripOuterFence 的剥壳策略一致）
  assert.deepEqual(composeEditedText({ mode: 'document', original: '旧文', reply: '\n# 新文\n' }), { ok: true, modified: '\n# 新文\n' })
  // 原文为空、回答非空：正常合成
  assert.deepEqual(composeEditedText({ mode: 'append', original: '', reply: '开头' }), { ok: true, modified: '开头' })
  assert.deepEqual(composeEditedText({ mode: 'document', original: '', reply: '开头' }), { ok: true, modified: '开头' })

  // 空回答（剥壳后只剩空白）：所有去向都不得进入审阅 / 写回
  for (const mode of ['replace', 'insert', 'append', 'document']) {
    for (const reply of ['', '   \n\t\n', null, undefined]) {
      const result = composeEditedText({ mode, original: '原文', position: 1, reply })
      assert.equal(result.ok, false, `${mode} 空回答应拒绝`)
      assert.equal(result.error, EMPTY_REPLY_MESSAGE)
      assert.equal(result.modified, '原文', '拒绝时 modified 保持原文（不产生可「保留全部」的空 hunk）')
    }
  }
  // document 模式下原文非空而回答为空 → 拒绝（不允许把整篇文档静默清空）
  const wipe = composeEditedText({ mode: 'document', original: '非空原文', reply: '' })
  assert.equal(wipe.ok, false)
  assert.match(wipe.error, /空内容/)
})

test('append / insert 合成 → diff → applyHunks 往返：保留全部时得到合成结果且续写不删原文', () => {
  const original = '# 标题\n\n第一段。\n'
  // 续写追加：原文以单个换行结尾 → 补空行后追加
  const appended = composeEditedText({ mode: 'append', original, reply: '第二段。\n\n第三段。' })
  assert.equal(appended.ok, true)
  assert.equal(appended.modified, '# 标题\n\n第一段。\n\n第二段。\n\n第三段。')
  const diff = diffLines(original, appended.modified)
  assert.ok(diff && diff.hunks.length > 0)
  assert.equal(applyHunks(original, diff.hunks), appended.modified)
  // 续写不得删除原文：原文整段仍是结果的前缀
  assert.ok(applyHunks(original, diff.hunks).startsWith(original), '续写不得删除原文')

  // insert：光标（位置 2 = 「一\n」之后）插入
  const inserted = composeEditedText({ mode: 'insert', original: '一\n二\n', position: '一\n'.length, reply: '插入段。\n' })
  assert.equal(inserted.ok, true)
  assert.equal(inserted.modified, '一\n插入段。\n二\n')
  const insertDiff = diffLines('一\n二\n', inserted.modified)
  assert.ok(insertDiff && insertDiff.hunks.length > 0)
  assert.equal(applyHunks('一\n二\n', insertDiff.hunks), inserted.modified)
})

test('resolveReviewOutcome：ready / empty / oversize（>5000 行显式确认）与截断告警', () => {
  // 正常修改 → ready
  const ready = diffLines('一\n二\n', '一\n改\n')
  const outcome = resolveReviewOutcome({ mode: 'document', original: '一\n二\n', modified: '一\n改\n', diff: ready })
  assert.equal(outcome.status, 'ready')
  assert.equal(outcome.warning, '')

  // 没有 hunk → empty（保留「没有检测到改动」状态）
  const same = diffLines('一\n二\n', '一\n二\n')
  assert.deepEqual(resolveReviewOutcome({ mode: 'replace', original: 'x', modified: 'x', diff: same }), { status: 'empty', warning: '' })

  // 长文：diffLines 返回 null → oversize（不得静默整段替换）
  const big = Array.from({ length: DEFAULT_REVIEW_LINES + 1 }, (_, index) => `行 ${index}`).join('\n')
  assert.equal(diffLines(big, `${big}\n新增`), null)
  const longDoc = resolveReviewOutcome({ mode: 'append', original: big, modified: `${big}\n\n新增`, diff: null, maxLines: DEFAULT_REVIEW_LINES })
  assert.equal(longDoc.status, 'oversize')
  assert.match(longDoc.warning, /超过 5000 行/)
  assert.match(longDoc.warning, /无法逐块对比/)
  assert.match(longDoc.warning, /Ctrl\+Z/)
  // replace 模式的长文告警说明会覆盖选中内容，不误称整篇
  const longSelection = resolveReviewOutcome({ mode: 'replace', original: big, modified: '新', diff: null, maxLines: DEFAULT_REVIEW_LINES })
  assert.equal(longSelection.status, 'oversize')
  assert.match(longSelection.warning, /选中内容/)
  assert.match(longSelection.warning, /Ctrl\+Z/)
  // document / insert 模式说明会更新整篇文档
  for (const mode of ['document', 'insert', 'append']) {
    const longFull = resolveReviewOutcome({ mode, original: big, modified: '短', diff: null, maxLines: DEFAULT_REVIEW_LINES })
    assert.equal(longFull.status, 'oversize')
    assert.match(longFull.warning, /文档过长/)
    assert.match(longFull.warning, /整篇文档/)
  }

  // 模型偷懒省略：ready 但带截断告警
  const original = '一二三四五六七八九十'
  const truncatedModified = '一……'
  const warn = resolveReviewOutcome({
    mode: 'replace',
    original,
    modified: truncatedModified,
    diff: diffLines(original, truncatedModified),
  })
  assert.equal(warn.status, 'ready')
  assert.equal(warn.warning, TRUNCATED_WARNING)
})

test('buildEditSettlement：仅 done 可写回；incomplete / cancelled / error 均 ok:false 且带明确文案', () => {
  assert.deepEqual(buildEditSettlement('done', { text: '完整回答' }), { ok: true, text: '完整回答', status: 'done' })
  // incomplete：回答被截断 → 不写回，明确提示
  const incomplete = buildEditSettlement('incomplete', { text: '半截回答' })
  assert.equal(incomplete.ok, false)
  assert.equal(incomplete.status, 'incomplete')
  assert.equal(incomplete.error.code, 'INCOMPLETE')
  assert.equal(incomplete.error.message, INCOMPLETE_WRITEBACK_MESSAGE)
  assert.match(incomplete.error.message, /未写回文档/)
  assert.equal(incomplete.text, '半截回答', '半截文本仍回传给面板展示')
  // cancelled：用户停止生成，不写回
  const cancelled = buildEditSettlement('cancelled', { text: '半截' })
  assert.equal(cancelled.ok, false)
  assert.equal(cancelled.error.code, 'CANCELLED')
  assert.match(cancelled.error.message, /已停止生成/)
  assert.equal(cancelled.text, '半截')
  // error：透传错误码与文案；缺省兜底
  const failed = buildEditSettlement('error', { text: '', error: { code: 'RATE_LIMIT', message: '请求过于频繁，请稍后重试' } })
  assert.deepEqual(failed, {
    ok: false,
    text: '',
    status: 'error',
    error: { code: 'RATE_LIMIT', message: '请求过于频繁，请稍后重试' },
  })
  assert.equal(buildEditSettlement('error', {}).error.code, 'UNKNOWN')
  assert.equal(buildEditSettlement('weird', { text: 'x' }).ok, false)
})
