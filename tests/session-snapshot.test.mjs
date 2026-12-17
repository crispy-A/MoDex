/**
 * AI 会话快照（纯函数）：
 * 渲染层落盘前会手写对象字面量逐字段挑选，历史上因此丢掉了 message.model 与
 * message.incompleteReason —— 恢复历史后模型标签变成当前模型、截断原因消失。
 * 这里锁住字段清单与剔除流式中间态的行为。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  SESSION_MESSAGE_FIELDS,
  buildSessionSnapshot,
  snapshotMessage,
} from '../src/renderer/js/session-snapshot.js'

const NOW_MS = 1700000000000
const now = () => NOW_MS

test('snapshotMessage：保留 model 与 incompleteReason', () => {
  const snapshot = snapshotMessage(
    {
      id: 'm_1',
      role: 'assistant',
      model: 'deepseek-v4-pro',
      content: '回答',
      reasoning: '思考',
      status: 'incomplete',
      incompleteReason: 'max_output_tokens',
      usage: { input: 1, output: 2 },
      durationMs: 1234,
      createdAt: 1699999999999,
    },
    now
  )
  assert.equal(snapshot.model, 'deepseek-v4-pro')
  assert.equal(snapshot.incompleteReason, 'max_output_tokens')
  assert.equal(snapshot.status, 'incomplete')
  assert.equal(snapshot.durationMs, 1234)
  assert.deepEqual(snapshot.usage, { input: 1, output: 2 })
})

test('snapshotMessage：输出的字段集合与 SESSION_MESSAGE_FIELDS 完全一致', () => {
  const snapshot = snapshotMessage(
    {
      id: 'm_1',
      role: 'assistant',
      model: 'deepseek-flash',
      content: 'a',
      reasoning: 'r',
      status: 'error',
      incompleteReason: 'x',
      usage: { input: 1, output: 1, total: 2 },
      error: { code: 'AUTH', message: 'bad' },
      durationMs: 10,
      createdAt: 5,
    },
    now
  )
  assert.deepEqual(Object.keys(snapshot), [...SESSION_MESSAGE_FIELDS])
})

test('snapshotMessage：流式消息不落盘，非法输入返回 null', () => {
  assert.equal(snapshotMessage({ id: 'm', role: 'assistant', status: 'streaming', content: '半截' }, now), null)
  assert.equal(snapshotMessage(null, now), null)
  assert.equal(snapshotMessage(undefined, now), null)
  assert.equal(snapshotMessage('x', now), null)
})

test('snapshotMessage：缺失字段回落默认值，createdAt 用注入时间补齐', () => {
  const snapshot = snapshotMessage({ id: 'm_2', role: 'user', content: 'hi' }, now)
  assert.equal(snapshot.status, 'done')
  assert.equal(snapshot.reasoning, '')
  assert.equal(snapshot.createdAt, NOW_MS)
  assert.equal(snapshot.model, undefined)
  assert.equal(snapshot.incompleteReason, undefined)
})

test('buildSessionSnapshot：剔除流式消息并保留会话级字段', () => {
  const snapshot = buildSessionSnapshot(
    {
      id: 's_1',
      title: '对话',
      model: 'deepseek-v4-pro',
      createdAt: 1,
      messages: [
        { id: 'm_1', role: 'user', content: '你好' },
        { id: 'm_2', role: 'assistant', status: 'streaming', content: '生成中' },
        {
          id: 'm_3',
          role: 'assistant',
          model: 'deepseek-v4-pro',
          status: 'incomplete',
          content: '答',
          incompleteReason: 'max_output_tokens',
        },
      ],
    },
    { fallbackModel: 'deepseek-flash', now }
  )
  assert.equal(snapshot.id, 's_1')
  assert.equal(snapshot.title, '对话')
  assert.equal(snapshot.model, 'deepseek-v4-pro')
  assert.equal(snapshot.updatedAt, NOW_MS)
  assert.deepEqual(
    snapshot.messages.map((message) => message.id),
    ['m_1', 'm_3']
  )
  assert.equal(snapshot.messages[1].model, 'deepseek-v4-pro')
  assert.equal(snapshot.messages[1].status, 'incomplete', '截断状态必须随快照落盘')
  assert.equal(snapshot.messages[1].incompleteReason, 'max_output_tokens')
})

test('buildSessionSnapshot：会话无 model 时用 fallbackModel，空会话与 null 输入', () => {
  const snapshot = buildSessionSnapshot({ id: 's', title: 't', messages: [] }, { fallbackModel: 'deepseek-flash', now })
  assert.equal(snapshot.model, 'deepseek-flash')
  assert.deepEqual(snapshot.messages, [])
  assert.equal(buildSessionSnapshot(null, { now }), null)
  // messages 非数组时按空处理，不抛错
  assert.deepEqual(buildSessionSnapshot({ id: 's', title: 't' }, { now }).messages, [])
})
