/**
 * 实时渲染块切分纯函数测试。
 * 覆盖：标题 / 段落 / 列表尾随空行裁剪 / 代码围栏保留、字符偏移、活动块判定。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import MarkdownIt from 'markdown-it'

import {
  activeBlockIndexes,
  blockIndexAt,
  blockIsActive,
  buildLineStarts,
  buildLiveBlocks,
  lineContentEnd,
} from '../src/renderer/live/blocks.js'

const md = new MarkdownIt({ html: false, linkify: true })

function parseBlocks(source) {
  const env = {}
  const tokens = md.parse(source, env)
  return { blocks: buildLiveBlocks(source, tokens), tokens, env }
}

test('buildLineStarts / lineContentEnd：普通文本、空行、末尾换行', () => {
  const source = 'a\n\nb\n'
  assert.deepEqual(buildLineStarts(source), [0, 2, 3, 5])
  assert.equal(lineContentEnd(source, buildLineStarts(source), 0), 1)
  assert.equal(lineContentEnd(source, buildLineStarts(source), 1), 2)
  assert.equal(lineContentEnd(source, buildLineStarts(source), 2), 4)
  assert.equal(lineContentEnd(source, buildLineStarts(source), 3), 5)
  assert.deepEqual(buildLineStarts(''), [0])
  assert.equal(lineContentEnd('', [0], 0), 0)
})

test('标题块：范围不含换行；按 Enter 后光标在下一行不激活标题块', () => {
  const source = '# 标题\n'
  const { blocks } = parseBlocks(source)
  assert.equal(blocks.length, 1)
  assert.deepEqual(
    {
      startLine: blocks[0].startLine,
      endLine: blocks[0].endLine,
      from: blocks[0].from,
      to: blocks[0].to,
      contentTo: blocks[0].contentTo,
      type: blocks[0].type,
    },
    { startLine: 0, endLine: 1, from: 0, to: 4, contentTo: 4, type: 'heading' }
  )
  assert.equal(blocks[0].tokens.map((token) => token.type).join(','), 'heading_open,inline,heading_close')
  // 光标在标题内容内 / 末尾：显示源码
  assert.equal(blockIsActive(blocks[0], { from: 0, to: 0 }), true)
  assert.equal(blockIsActive(blocks[0], { from: 4, to: 4 }), true)
  // 换行后（下一行行首 / 文档末尾）：标题块渲染
  assert.equal(blockIsActive(blocks[0], { from: 5, to: 5 }), false)
})

test('多块：标题与正文块偏移正确；跨块选区激活被覆盖的块', () => {
  const source = '# 标题\n\n正文'
  const { blocks } = parseBlocks(source)
  assert.equal(blocks.length, 2)
  assert.deepEqual(
    blocks.map((block) => [block.type, block.from, block.to]),
    [
      ['heading', 0, 4],
      ['paragraph', 6, 8],
    ]
  )
  const indexes = activeBlockIndexes(blocks, [{ from: 2, to: 7 }])
  assert.deepEqual([...indexes].sort((a, b) => a - b), [0, 1])
  assert.equal(blockIndexAt(blocks, 7), 1)
  assert.equal(blockIndexAt(blocks, 5), -1)
})

test('列表块：裁剪尾随空行，不吞掉块间空白行', () => {
  const source = '- a\n- b\n\nnext'
  const { blocks } = parseBlocks(source)
  assert.equal(blocks.length, 2)
  assert.equal(blocks[0].type, 'bullet_list')
  assert.equal(source.slice(blocks[0].from, blocks[0].contentTo), '- a\n- b')
  assert.equal(blocks[0].endLine, 2)
  assert.equal(blocks[1].type, 'paragraph')
  assert.equal(source.slice(blocks[1].from, blocks[1].contentTo), 'next')
  // 光标在列表后的空行 / 下一段：不激活列表
  assert.equal(blockIsActive(blocks[0], { from: 8, to: 8 }), false)
  assert.equal(blockIsActive(blocks[0], { from: 9, to: 9 }), false)
})

test('代码围栏：保留块内空行（不被尾随空行裁剪）', () => {
  const source = '```js\nx\n\n```\n\npara'
  const { blocks } = parseBlocks(source)
  assert.equal(blocks[0].type, 'fence')
  assert.equal(blocks[0].endLine, 4)
  assert.equal(source.slice(blocks[0].from, blocks[0].contentTo), '```js\nx\n\n```')
  assert.equal(blocks[1].type, 'paragraph')
})

test('多行段落、空文档与未闭合代码围栏', () => {
  const paragraph = parseBlocks('para one\nline two').blocks
  assert.equal(paragraph.length, 1)
  assert.equal(paragraph[0].contentTo, 'para one\nline two'.length)
  assert.equal(blockIsActive(paragraph[0], { from: 16, to: 16 }), true)
  assert.equal(blockIsActive(paragraph[0], { from: 17, to: 17 }), true)

  assert.deepEqual(parseBlocks('').blocks, [])
  const unclosed = parseBlocks('```\ncode').blocks
  assert.equal(unclosed.length, 1)
  assert.equal(unclosed[0].type, 'fence')
  assert.equal(unclosed[0].contentTo, '```\ncode'.length)
})

test('活动块判定：折叠光标在块内容末尾算激活，超出不算；非折叠选区要求与内容相交', () => {
  const block = { contentFrom: 10, contentTo: 20 }
  assert.equal(blockIsActive(block, { from: 10, to: 10 }), true)
  assert.equal(blockIsActive(block, { from: 20, to: 20 }), true)
  assert.equal(blockIsActive(block, { from: 21, to: 21 }), false)
  assert.equal(blockIsActive(block, { from: 9, to: 9 }), false)
  assert.equal(blockIsActive(block, { from: 20, to: 25 }), true)
  assert.equal(blockIsActive(block, { from: 5, to: 10 }), false)
  assert.equal(blockIsActive(block, { from: 5, to: 11 }), true)
  assert.equal(blockIsActive(block, { from: 0, to: 0 }), false)
})
