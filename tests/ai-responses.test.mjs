'use strict'

/** Responses 协议层单元测试：请求构造、事件/用量/错误归一化。 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildResponsesRequest,
  normalizeUsage,
  normalizeResponseEvent,
  normalizeResponseFailed,
  normalizeHttpError,
  normalizeNetworkError,
  streamResponses,
} from '../src/main/ai/responses-client.js'
import { CONTEXT_LIMIT, MODEL_MAX_OUTPUT_TOKENS } from '../src/main/ai/provider-registry.js'

test('buildResponsesRequest：URL/headers/body 基本结构', () => {
  const request = buildResponsesRequest({
    baseUrl: 'http://127.0.0.1:1234/',
    model: 'deepseek-flash',
    messages: [
      { role: 'user', content: '你好' },
      { role: 'assistant', content: '你好呀' },
      { role: 'user', content: '继续' },
    ],
  })
  assert.equal(request.url, 'http://127.0.0.1:1234/responses')
  assert.equal(request.headers['content-type'], 'application/json')
  assert.equal(request.headers.authorization, undefined, 'Authorization 由调用方注入')
  assert.equal(request.body.model, 'deepseek-flash')
  assert.equal(request.body.stream, true)
  assert.equal(request.body.input.length, 3)
  assert.deepEqual(request.body.input[1], { role: 'assistant', content: '你好呀' })
  assert.ok(request.body.instructions.includes('MoDex'))
  assert.equal(request.meta.truncated, false)
})

test('buildResponsesRequest：默认窗口（auto）下文档上下文不再按 20k 截断', () => {
  const context = { fileName: '示例.md', content: 'A'.repeat(CONTEXT_LIMIT + 500) }
  const request = buildResponsesRequest({ baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-pro', messages: [{ role: 'user', content: '总结' }], context })
  assert.ok(request.body.instructions.includes('<当前文档 name="示例.md">'))
  assert.ok(request.body.instructions.includes('A'.repeat(CONTEXT_LIMIT + 500)))
  assert.equal(request.meta.truncated, false)
  assert.equal(request.meta.contextChars, CONTEXT_LIMIT + 500)
  assert.equal(request.meta.windowTokens, 1024 * 1024)
  assert.equal(request.meta.maxOutputTokens, 8192)
})

test('buildResponsesRequest：小窗口（32k）+ 4K 输出时文档按预算截断', () => {
  const context = { fileName: '示例.md', content: 'A'.repeat(30000) }
  const request = buildResponsesRequest({
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-v4-pro',
    messages: [{ role: 'user', content: '总结' }],
    context,
    contextWindow: '32k',
    maxOutputTokens: 4096,
  })
  assert.equal(request.body.max_output_tokens, 4096)
  assert.equal(request.meta.windowTokens, 32 * 1024)
  assert.equal(request.meta.truncated, true)
  assert.ok(request.meta.contextChars > 0 && request.meta.contextChars < 30000)
  assert.ok(request.body.instructions.includes('A'.repeat(request.meta.contextChars)))
  assert.ok(!request.body.instructions.includes('A'.repeat(request.meta.contextChars + 1)))
})

test('buildResponsesRequest：最大输出 token 预设与官方上限', () => {
  const base = { baseUrl: 'https://x', model: 'deepseek-flash', messages: [{ role: 'user', content: 'hi' }] }
  assert.equal(buildResponsesRequest(base).body.max_output_tokens, 8192)
  assert.equal(buildResponsesRequest({ ...base, maxOutputTokens: 16384 }).body.max_output_tokens, 16384)
  assert.equal(buildResponsesRequest({ ...base, maxOutputTokens: 999999 }).body.max_output_tokens, MODEL_MAX_OUTPUT_TOKENS)
  assert.equal(buildResponsesRequest({ ...base, maxOutputTokens: 1 }).body.max_output_tokens, 1024)
})

test('buildResponsesRequest：reasoning.effort 默认 high，支持 none/low/max', () => {
  const base = { baseUrl: 'https://x', model: 'deepseek-flash', messages: [{ role: 'user', content: 'hi' }] }
  assert.deepEqual(buildResponsesRequest(base).body.reasoning, { effort: 'high' })
  assert.deepEqual(buildResponsesRequest({ ...base, reasoningEffort: 'none' }).body.reasoning, { effort: 'none' })
  assert.deepEqual(buildResponsesRequest({ ...base, reasoningEffort: 'max' }).body.reasoning, { effort: 'max' })
  assert.deepEqual(buildResponsesRequest({ ...base, reasoningEffort: 'ultra' }).body.reasoning, { effort: 'high' })
})

test('buildResponsesRequest：窗口不足时按最旧优先裁剪历史消息', () => {
  const messages = Array.from({ length: 60 }, (_, index) => ({
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: '中'.repeat(400),
  }))
  const request = buildResponsesRequest({
    baseUrl: 'https://x',
    model: 'deepseek-flash',
    messages,
    contextWindow: '32k',
    maxOutputTokens: 16384,
  })
  assert.ok(request.body.input.length < 60)
  assert.ok(request.meta.droppedMessages > 0)
  assert.equal(request.body.input[0].role, 'user')
  assert.equal(request.body.input[request.body.input.length - 1].content, messages[messages.length - 1].content)
})

test('buildResponsesRequest：无 context 不注入文档块', () => {
  const request = buildResponsesRequest({ baseUrl: 'https://x', model: 'm', messages: [{ role: 'user', content: 'hi' }] })
  assert.ok(!request.body.instructions.includes('<当前文档'))
  assert.equal(request.meta.truncated, false)
})

test('normalizeUsage：缺失/部分字段兜底', () => {
  assert.deepEqual(normalizeUsage(undefined), { input: 0, output: 0, total: 0 })
  assert.deepEqual(normalizeUsage({ input_tokens: 10, output_tokens: 5 }), { input: 10, output: 5, total: 15 })
  assert.deepEqual(normalizeUsage({ input_tokens: 10, output_tokens: 5, total_tokens: 99 }), { input: 10, output: 5, total: 99 })
})

test('normalizeResponseEvent：文本/思考增量', () => {
  assert.deepEqual(normalizeResponseEvent({ type: 'response.output_text.delta', delta: '你好' }), {
    type: 'text_delta',
    delta: '你好',
  })
  assert.deepEqual(normalizeResponseEvent({ type: 'response.reasoning_text.delta', delta: '思考' }), {
    type: 'reasoning_delta',
    delta: '思考',
  })
  assert.equal(normalizeResponseEvent({ type: 'response.output_text.delta', delta: '' }), null)
  assert.equal(normalizeResponseEvent({ type: 'response.output_text.delta' }), null)
})

test('normalizeResponseEvent：completed / incomplete / failed', () => {
  assert.deepEqual(
    normalizeResponseEvent({ type: 'response.completed', response: { usage: { input_tokens: 3, output_tokens: 4 } } }),
    { type: 'completed', usage: { input: 3, output: 4, total: 7 } }
  )
  assert.deepEqual(
    normalizeResponseEvent({
      type: 'response.incomplete',
      response: { usage: { input_tokens: 1, output_tokens: 2 }, incomplete_details: { reason: 'max_output_tokens' } },
    }),
    { type: 'incomplete', usage: { input: 1, output: 2, total: 3 }, reason: 'max_output_tokens' }
  )
  const failed = normalizeResponseEvent({
    type: 'response.failed',
    response: { error: { code: 'rate_limit_exceeded', message: 'slow down' } },
  })
  assert.equal(failed.type, 'failed')
  assert.equal(failed.error.code, 'RATE_LIMIT')
  assert.equal(failed.error.retryable, true)
})

test('normalizeResponseEvent：未知事件返回 null', () => {
  assert.equal(normalizeResponseEvent({ type: 'response.created' }), null)
  assert.equal(normalizeResponseEvent({ type: 'response.output_item.added' }), null)
  assert.equal(normalizeResponseEvent(null), null)
})

test('normalizeResponseFailed：鉴权/余额/未知映射', () => {
  assert.equal(normalizeResponseFailed({ error: { code: 'invalid_api_key' } }).code, 'AUTH')
  assert.equal(normalizeResponseFailed({ error: { code: 'insufficient_quota' } }).code, 'BALANCE')
  const generic = normalizeResponseFailed({ error: { code: 'boom', message: 'x' } })
  assert.equal(generic.code, 'API_ERROR')
  assert.equal(generic.retryable, true)
})

test('normalizeHttpError：状态码映射与 detail 提取', () => {
  const auth = normalizeHttpError(401, JSON.stringify({ error: { message: 'Invalid API key' } }))
  assert.equal(auth.code, 'AUTH')
  assert.equal(auth.retryable, false)
  assert.equal(auth.status, 401)
  assert.equal(auth.detail, 'Invalid API key')

  const rate = normalizeHttpError(429, '')
  assert.equal(rate.code, 'RATE_LIMIT')
  assert.equal(rate.retryable, true)

  const balance = normalizeHttpError(402, '')
  assert.equal(balance.code, 'BALANCE')

  const invalid = normalizeHttpError(400, 'bad body')
  assert.equal(invalid.code, 'INVALID_REQUEST')
  assert.equal(invalid.detail, 'bad body')

  const server = normalizeHttpError(503, '')
  assert.equal(server.code, 'SERVER')
  assert.equal(server.retryable, true)
})

test('normalizeNetworkError：网络错误可重试', () => {
  const error = normalizeNetworkError(new Error('ECONNRESET'))
  assert.equal(error.code, 'NETWORK')
  assert.equal(error.retryable, true)
  assert.ok(error.detail.includes('ECONNRESET'))
})

// ---------------------------------------------------------------------------
// streamResponses：终态判定与「连接提前结束」失败
// ---------------------------------------------------------------------------

/** 用一段 SSE 文本构造 fetch 响应（读完即关闭连接） */
function sseBodyResponse(events) {
  const encoder = new TextEncoder()
  const text = events
    .map(({ event, data }) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    .join('')
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(text))
        controller.close()
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  )
}

const STREAM_BODY = {
  url: 'http://mock.local/responses',
  headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
  body: { model: 'deepseek-flash' },
  firstByteTimeoutMs: 2000,
  idleTimeoutMs: 2000,
}

test('streamResponses：收到 completed → 成功，增量按顺序回调', async () => {
  const deltas = []
  const result = await streamResponses({
    ...STREAM_BODY,
    fetchImpl: async () =>
      sseBodyResponse([
        { event: 'response.created', data: { type: 'response.created' } },
        { event: 'response.output_text.delta', data: { type: 'response.output_text.delta', delta: '你好' } },
        { event: 'response.output_text.delta', data: { type: 'response.output_text.delta', delta: '，MoDex' } },
        {
          event: 'response.completed',
          data: { type: 'response.completed', response: { usage: { input_tokens: 3, output_tokens: 4 } } },
        },
      ]),
    onEvent: (event) => deltas.push(event),
  })
  assert.equal(result.ok, true)
  assert.equal(result.terminal.type, 'completed')
  assert.deepEqual(result.terminal.usage, { input: 3, output: 4, total: 7 })
  assert.equal(typeof result.durationMs, 'number')
  assert.deepEqual(
    deltas.map((event) => event.delta),
    ['你好', '，MoDex']
  )
})

test('streamResponses：已收到部分 delta 后提前 EOF（无终态事件）→ NETWORK 失败', async () => {
  const deltas = []
  const result = await streamResponses({
    ...STREAM_BODY,
    fetchImpl: async () =>
      sseBodyResponse([
        { event: 'response.created', data: { type: 'response.created' } },
        { event: 'response.output_text.delta', data: { type: 'response.output_text.delta', delta: '前半段' } },
        { event: 'response.output_text.delta', data: { type: 'response.output_text.delta', delta: '，还没写完' } },
        // 连接在此关闭：没有 response.completed / incomplete / failed
      ]),
    onEvent: (event) => deltas.push(event),
  })
  assert.equal(result.ok, false, '未收到终态事件不得当成功')
  assert.equal(result.terminal, undefined)
  assert.equal(result.error.code, 'NETWORK')
  assert.equal(result.error.message, '连接提前结束，回答可能不完整，请重试')
  assert.equal(result.error.retryable, true)
  // 已收到的增量仍应回调给调用方（面板可展示半截内容）
  assert.deepEqual(
    deltas.map((event) => event.delta),
    ['前半段', '，还没写完']
  )
})

test('streamResponses：空流直接 EOF → NETWORK 失败', async () => {
  const result = await streamResponses({
    ...STREAM_BODY,
    fetchImpl: async () => sseBodyResponse([]),
    onEvent: () => {},
  })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'NETWORK')
  assert.equal(result.error.retryable, true)
  assert.match(result.error.message, /连接提前结束/)
})

test('streamResponses：incomplete / failed 终态 → ok:true 且 terminal 透传（由 ai-service 发对应事件）', async () => {
  const incomplete = await streamResponses({
    ...STREAM_BODY,
    fetchImpl: async () =>
      sseBodyResponse([
        { event: 'response.output_text.delta', data: { type: 'response.output_text.delta', delta: '半截' } },
        {
          event: 'response.incomplete',
          data: {
            type: 'response.incomplete',
            response: { usage: { input_tokens: 1, output_tokens: 2 }, incomplete_details: { reason: 'max_output_tokens' } },
          },
        },
      ]),
    onEvent: () => {},
  })
  assert.equal(incomplete.ok, true)
  assert.equal(incomplete.terminal.type, 'incomplete')
  assert.equal(incomplete.terminal.reason, 'max_output_tokens')
  assert.deepEqual(incomplete.terminal.usage, { input: 1, output: 2, total: 3 })

  const failed = await streamResponses({
    ...STREAM_BODY,
    fetchImpl: async () =>
      sseBodyResponse([
        { event: 'response.failed', data: { type: 'response.failed', response: { error: { code: 'rate_limit_exceeded' } } } },
      ]),
    onEvent: () => {},
  })
  assert.equal(failed.ok, true)
  assert.equal(failed.terminal.type, 'failed')
  assert.equal(failed.terminal.error.code, 'RATE_LIMIT')
})
