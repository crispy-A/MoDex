/**
 * 活动编辑器代理测试：textarea / 实时渲染编辑器之间按当前视图分发，
 * 查找栏由 overrides 统一接管。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { createEditorProxy } from '../src/renderer/js/editor-proxy.js'

test('editor-proxy：按 getActive 切换目标，方法与返回值原样透传', () => {
  const first = {
    getContent: () => 'first',
    replaceRange: (start, end, text) => ({ ok: true, start, end, text }),
  }
  const second = {
    getContent: () => 'second',
    undo: () => true,
  }
  let active = first
  const proxy = createEditorProxy({ getActive: () => active })
  assert.equal(proxy.getContent(), 'first')
  assert.deepEqual(proxy.replaceRange(1, 2, 'x'), { ok: true, start: 1, end: 2, text: 'x' })
  assert.equal(proxy.undo(), undefined)
  active = second
  assert.equal(proxy.getContent(), 'second')
  assert.equal(proxy.undo(), true)
  assert.equal(proxy.replaceRange(0, 0, 'x'), undefined)
})

test('editor-proxy：overrides 优先（共享查找栏），缺失 active 时安全返回 undefined', () => {
  let opens = 0
  const proxy = createEditorProxy({
    getActive: () => null,
    overrides: {
      openFind: () => {
        opens += 1
        return 'opened'
      },
      isFindOpen: () => opens > 0,
    },
  })
  assert.equal(proxy.openFind(), 'opened')
  assert.equal(proxy.isFindOpen(), true)
  assert.equal(proxy.getContent(), undefined)
  assert.equal(proxy.applyWordWrap(true), undefined)
})

test('editor-proxy：overrides 可在初始化后动态读取（findBar 晚于 proxy 创建）', () => {
  let controller = null
  const proxy = createEditorProxy({
    getActive: () => ({ getContent: () => 'x' }),
    overrides: {
      isFindOpen: () => Boolean(controller?.isOpen?.()),
      closeFind: () => {
        controller?.close?.()
      },
    },
  })
  assert.equal(proxy.isFindOpen(), false)
  controller = { isOpen: () => true, close() { controller = null } }
  assert.equal(proxy.isFindOpen(), true)
  proxy.closeFind()
  assert.equal(controller, null)
})
