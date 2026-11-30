/**
 * 渲染层性能辅助函数（纯函数）：
 * - rootsSignature：只有根集合/激活根变化才持久化，展开折叠不写盘
 * - streamRenderInterval：流式回答越长，markdown 全量重解析降频越多
 * - rebasePath：父目录重命名后迁移已打开文档的路径
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { rebasePath, rootsSignature, streamRenderInterval } from '../src/renderer/js/util.js'

test('rootsSignature：根顺序或激活根变化时签名变化', () => {
  const a = rootsSignature(['D:\\notes', 'D:\\work'], 'D:\\notes')
  assert.equal(a, rootsSignature(['D:\\notes', 'D:\\work'], 'D:\\notes'))
  // 展开/折叠不改变根集合，签名必须稳定
  assert.equal(a, rootsSignature(['D:\\notes', 'D:\\work'], 'D:\\notes'))
  // 激活根变化
  assert.notEqual(a, rootsSignature(['D:\\notes', 'D:\\work'], 'D:\\work'))
  // 顺序变化
  assert.notEqual(a, rootsSignature(['D:\\work', 'D:\\notes'], 'D:\\notes'))
  // 大小写与分隔符按 Windows 语义归一
  assert.equal(a, rootsSignature(['d:/notes', 'D:\\work'], 'd:/notes'))
  // 空列表
  assert.equal(rootsSignature([], null), rootsSignature([], null))
})

test('streamRenderInterval：短回答 50ms，长回答自适应降频', () => {
  assert.equal(streamRenderInterval(0), 50)
  assert.equal(streamRenderInterval(19999), 50)
  assert.equal(streamRenderInterval(20000), 120)
  assert.equal(streamRenderInterval(59999), 120)
  assert.equal(streamRenderInterval(60000), 200)
  assert.equal(streamRenderInterval(500000), 200)
  // 非法输入按 0 处理
  assert.equal(streamRenderInterval(undefined), 50)
  assert.equal(streamRenderInterval('abc'), 50)
})

test('rebasePath：父目录改名后迁移其中的文档路径', () => {
  // 目录改名：只替换前缀，剩余层级保留
  assert.equal(rebasePath('D:\\notes\\sub\\a.md', 'D:\\notes', 'D:\\notes2'), 'D:\\notes2\\sub\\a.md')
  // 文件自身改名：整条路径等于旧路径
  assert.equal(rebasePath('D:\\notes\\a.md', 'D:\\notes\\a.md', 'D:\\notes\\b.md'), 'D:\\notes\\b.md')
  // 仅大小写改名
  assert.equal(rebasePath('D:\\notes\\a.md', 'D:\\notes\\a.md', 'D:\\notes\\A.md'), 'D:\\notes\\A.md')
})

test('rebasePath：比较按 Windows 语义，但不改写尾部原始大小写', () => {
  assert.equal(rebasePath('d:\\NOTES\\Sub\\A.md', 'D:\\notes', 'D:\\Archive'), 'D:\\Archive\\Sub\\A.md')
  // 旧前缀自带尾部分隔符
  assert.equal(rebasePath('D:\\notes\\sub\\a.md', 'D:\\notes\\', 'D:\\notes2'), 'D:\\notes2\\sub\\a.md')
  // 目标目录是盘符根
  assert.equal(rebasePath('D:\\notes\\a.md', 'D:\\notes', 'D:\\'), 'D:\\a.md')
})

test('rebasePath：不在被改名目录下的路径返回 null', () => {
  assert.equal(rebasePath('D:\\other\\a.md', 'D:\\notes', 'D:\\archive'), null)
  // 前缀相似但不是同一层目录，不能被误迁移
  assert.equal(rebasePath('D:\\notes2\\b.md', 'D:\\notes', 'D:\\archive'), null)
  // 空输入
  assert.equal(rebasePath('', 'D:\\notes', 'D:\\archive'), null)
  assert.equal(rebasePath('D:\\notes\\a.md', '', 'D:\\archive'), null)
  assert.equal(rebasePath('D:\\notes\\a.md', 'D:\\notes', ''), null)
  assert.equal(rebasePath(null, 'D:\\notes', 'D:\\archive'), null)
})
