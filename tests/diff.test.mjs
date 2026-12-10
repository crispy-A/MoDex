/**
 * 行级 diff 单元测试：
 * - 不变量：对原文应用全部 hunk 必须得到修改后全文（applyHunks）
 * - hunk 拆分：相邻变更之间有相同行即拆为两处；上下文只用于显示、不进入替换区
 * - 边界：空文档、CRLF、超限退化、大段中间段的整段替换回退
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { diffLines, splitLines, editScript, groupHunks, DEFAULT_MAX_LINES, CONTEXT } from '../src/renderer/js/diff.js'
import { applyHunks, looksTruncated } from '../src/renderer/js/ai-apply.js'

/** 对每个用例断言：diff 非空且「应用全部 hunk」还原出 modified */
const roundTripCases = {
  单行替换: ['# 标题\n\n第一段。\n\n第二段。\n', '# 标题\n\n第一段改。\n\n第二段。\n'],
  多处修改: ['a\nb\nc\nd\ne\nf\ng\n', 'a\nB\nc\nd\nE\nf\ng\n'],
  新增段落: ['一\n二\n', '一\n\n新段落 A\n新段落 B\n\n二\n'],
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

test('looksTruncated：新文远短于原文且含省略模式才告警', () => {
  assert.equal(looksTruncated('一二三四五六七八九十', '一……'), true)
  assert.equal(looksTruncated('一二三四五六七八九十', '一二三四五六七八九十'), false)
  // 短但没有省略模式：不告警（可能就是大幅删减）
  assert.equal(looksTruncated('一二三四五六七八九十', '一二三'), false)
  // 有省略号但长度相当（如引用了含省略号的原文）：不告警
  assert.equal(looksTruncated('一二三四五六七八九十', '一二三四五六……'), false)
})
