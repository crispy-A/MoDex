/**
 * 预览 DOM ↔ 源码映射（纯 token 标注部分）测试：
 * - 行内格式 / 链接 / 行内代码 / 软换行 / 引用 / 列表 / 表格 / 任务列表的文本 token
 *   都能定位到精确源码片段；
 * - 渲染规则只在 token 带 meta 时包 data-src 映射 span（普通 renderMarkdown 输出不变）；
 * - 无法逐字节定位（如 HTML 实体）时宁可不标注，交由上层拒绝或退化处理。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const markdownitFactory = require('markdown-it')
globalThis.window = { markdownit: markdownitFactory }

const { parseMarkdown, renderMarkdown, renderMarkdownTokens } = await import('../src/renderer/js/markdown.js')
const { annotatePreviewTokens } = await import('../src/renderer/js/preview-source-map.js')
const { buildLiveBlocks } = await import('../src/renderer/live/blocks.js')

function collectInlineTokens(tokens) {
  const result = []
  const visit = (token) => {
    if (!token) return
    if (token.type === 'text' || token.type === 'code_inline') result.push(token)
    if (Array.isArray(token.children)) token.children.forEach(visit)
  }
  for (const token of tokens) {
    if (token.type === 'inline') (token.children || []).forEach(visit)
  }
  return result
}

function prepare(source) {
  const parsed = parseMarkdown(source)
  const blocks = buildLiveBlocks(source, parsed.tokens)
  annotatePreviewTokens(source, parsed.tokens, blocks)
  return { ...parsed, blocks }
}

test('行内格式 / 链接 / 行内代码：text 与 code_inline token 映射到去除标记后的源码片段', () => {
  const source = '包含 **加粗**、*斜体*、`行内代码` 和 [外部链接](https://example.com) 等。'
  const { tokens } = prepare(source)
  const mapped = collectInlineTokens(tokens).filter((token) => token.meta?.srcStart !== undefined)
  assert.ok(mapped.length >= 6)
  for (const token of mapped) {
    assert.equal(source.slice(token.meta.srcStart, token.meta.srcEnd), token.content)
  }
  for (const needle of ['加粗', '斜体', '行内代码', '外部链接', '等。']) {
    const token = mapped.find((item) => item.content.includes(needle))
    assert.ok(token, `应映射 ${needle}`)
    const expectedStart = source.indexOf(token.content)
    assert.equal(token.meta.srcStart, expectedStart)
    assert.equal(token.meta.srcEnd, expectedStart + token.content.length)
  }
})

test('软换行、引用前缀与嵌套列表：文本 token 按源码顺序逐一映射', () => {
  const source = [
    '> 第一行',
    '> 第二行',
    '',
    '- 列表项一',
    '  - 嵌套项 A',
    '- 列表项二',
  ].join('\n')
  const { tokens } = prepare(source)
  const mapped = collectInlineTokens(tokens).filter((token) => token.meta?.srcStart !== undefined)
  for (const token of mapped) {
    assert.equal(source.slice(token.meta.srcStart, token.meta.srcEnd), token.content)
  }
  for (const needle of ['第一行', '第二行', '列表项一', '嵌套项 A', '列表项二']) {
    const token = mapped.find((item) => item.content === needle)
    assert.ok(token, `应映射 ${needle}`)
    assert.equal(token.meta.srcStart, source.indexOf(needle))
  }
})

test('表格、标题、任务列表：单元格与任务文本映射到源码', () => {
  const source = ['# 标题', '', '| 列A | 列B |', '| --- | --- |', '| 甲 | 乙 |', '', '- [x] 已完成', '- [ ] 待完成'].join('\n')
  const { tokens } = prepare(source)
  const mapped = collectInlineTokens(tokens).filter((token) => token.meta?.srcStart !== undefined)
  for (const token of mapped) {
    assert.equal(source.slice(token.meta.srcStart, token.meta.srcEnd), token.content)
  }
  for (const needle of ['标题', '列A', '列B', '甲', '乙', '已完成', '待完成']) {
    const token = mapped.find((item) => item.content === needle)
    assert.ok(token, `应映射 ${needle}`)
    assert.equal(token.meta.srcStart, source.indexOf(needle))
  }
})

test('渲染规则：只有带 token.meta 的预览渲染才包 md-src-text；普通 renderMarkdown 不变', () => {
  const source = '前缀 **加粗** 后缀'
  const { tokens, env, blocks } = prepare(source)
  const paragraph = blocks.find((block) => block.type === 'paragraph')
  assert.ok(paragraph)
  const html = renderMarkdownTokens(paragraph.tokens, env)
  const start = source.indexOf('加粗')
  assert.match(html, new RegExp(`<span class="md-src-text" data-src-start="${start}" data-src-end="${start + 2}">加粗</span>`))
  assert.match(html, /<strong>/)
  // 普通渲染（AI 消息等）不注入 meta，不应出现映射 span
  assert.equal(renderMarkdown(source).includes('md-src-text'), false)
  assert.equal(renderMarkdown(source).includes('data-src-start'), false)
  // token.meta 不参与 markdown-it 的 token 序列化；tokens 仍可用于二次渲染
  assert.ok(tokens.length > 0)
})

test('HTML 实体等非等长源码：无法逐字节定位时不写 meta（由上层安全退化）', () => {
  const source = 'A &amp; B'
  const { tokens } = prepare(source)
  const textTokens = collectInlineTokens(tokens).filter((token) => token.type === 'text')
  assert.equal(textTokens.length, 1)
  assert.equal(textTokens[0].content, 'A & B')
  assert.equal(textTokens[0].meta?.srcStart, undefined)
  assert.equal(textTokens[0].meta?.srcEnd, undefined)
})

test('代码块与代码块内文本不混入行内映射（fence token 不产生 text meta）', () => {
  const source = ['```js', 'const a = 1', '```', '', '段落 `x` 结束'].join('\n')
  const { tokens, blocks } = prepare(source)
  assert.equal(blocks[0].type, 'fence')
  assert.equal(blocks[0].tokens[0].meta?.srcStart, undefined)
  const mapped = collectInlineTokens(tokens).filter((token) => token.meta?.srcStart !== undefined)
  for (const token of mapped) {
    assert.equal(source.slice(token.meta.srcStart, token.meta.srcEnd), token.content)
  }
  const inlineCode = mapped.find((item) => item.type === 'code_inline')
  assert.ok(inlineCode)
  assert.equal(inlineCode.content, 'x')
  assert.equal(inlineCode.meta.srcStart, source.indexOf('`x`') + 1)
})
