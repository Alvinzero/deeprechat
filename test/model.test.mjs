import assert from 'node:assert/strict'
import { test } from 'node:test'

test('DeepSeek 协议参数、SSE、拒答、费用和文件错误映射（本地替身）', async t => {
  const previous = process.env.DEEPSEEK_API_KEY
  process.env.DEEPSEEK_API_KEY = 'offline-protocol-fixture'
  const { streamModel, modelMessages, uploadModelFile } = await import('../server/model.mjs')
  t.after(() => {
    if (previous === undefined) delete process.env.DEEPSEEK_API_KEY
    else process.env.DEEPSEEK_API_KEY = previous
  })
  const events = [
    { type: 'message_start', message: { usage: { input_tokens: 20 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '测试流式' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'citations_delta', citation: { url: 'https://example.test/', title: '验收' } } },
    { type: 'message_delta', delta: { stop_reason: 'refusal', title: '验收标题' }, usage: { output_tokens: 7 } },
    { type: 'message_stop' },
  ]
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    assert(new URL(url).hostname === 'api.deepseek.com')
    assert(request.headers['x-api-key'] === 'offline-protocol-fixture')
    if (url.endsWith('/files')) {
      assert.equal(request.body.get('purpose'), 'rich_layout_recognition')
      return new Response(JSON.stringify({ id: 'file-fixture' }))
    }
    const body = JSON.parse(request.body)
    assert.equal(body.model, 'deepseek-flash')
    assert.equal(body.safety_check.level, 'high')
    assert.equal(body.thinking.type, 'enabled')
    assert.deepEqual(body.tools.map(tool => tool.type), ['deepseek_web_search', 'deepseek_read_url'])
    const bytes = new TextEncoder().encode(events.map(event => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join(''))
    return new Response(new ReadableStream({ start(stream) {
      for (let i = 0; i < bytes.length; i += 7) stream.enqueue(bytes.slice(i, i + 7))
      stream.close()
    } }))
  })
  const signal = new AbortController().signal
  assert.equal(await uploadModelFile({ name: 'test.pdf', layout: true, type: 'application/pdf' }, Buffer.from('%PDF-'), signal), 'file-fixture')
  const options = { thinking: true, search: true, urls: true }
  const date = new Date('2026-11-18T16:05:00Z')
  const messages = modelMessages({ tail: [] }, { text: '今天有什么新闻？' }, [], undefined, date)
  assert.deepEqual(messages[0], { role: 'latest_reminder', content: '2026-11-19,星期四,,Web,中文' })
  assert.equal(messages[1].role, 'user')
  const received = await Array.fromAsync(streamModel({ messages, system: '安全', options, title: true, signal }))
  assert(received.some(event => event.refused))
  assert(received.some(event => event.delta === '测试流式'))
  assert(received.some(event => event.citation?.title === '验收'))
  assert.equal(received.at(-1).usage.input_tokens, 20)
  assert.equal(received.at(-1).usage.output_tokens, 7)
})

test('DeepSeek 思考用时合计排除网页搜索与阅读等待', async t => {
  const { streamModel, withModelKey } = await import('../server/model.mjs')
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const events = [
    [0, { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '先查询资料。' } }],
    [230, { type: 'content_block_stop', index: 0 }],
    [300, { type: 'content_block_start', index: 1, content_block: { type: 'server_tool_use', name: 'deepseek_web_search',
      id: 'search-1', input: { action: 'search', queries: ['资料'] } } }],
    [5400, { type: 'content_block_start', index: 2, content_block: { type: 'web_search_tool_result', tool_use_id: 'search-1', content: [] } }],
    [5500, { type: 'content_block_start', index: 3, content_block: { type: 'thinking', thinking: '再组织回复。' } }],
    [6200, { type: 'content_block_stop', index: 3 }],
    [6600, { type: 'content_block_start', index: 4, content_block: { type: 'text', text: '' } }],
    [6700, { type: 'content_block_delta', index: 4, delta: { type: 'text_delta', text: '回答' } }],
    [6750, { type: 'message_delta', delta: { stop_reason: 'end_turn' } }],
    [6800, { type: 'message_stop' }],
  ]
  t.mock.method(globalThis, 'fetch', async () => {
    const encoder = new TextEncoder()
    const stream = new ReadableStream({
      pull(controller) {
        if (!events.length) return controller.close()
        const [time, event] = events.shift()
        now = time
        controller.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n'))
      },
    }, { highWaterMark: 0 })
    return new Response(stream)
  })
  const received = await withModelKey('offline-protocol-fixture', () => Array.fromAsync(streamModel({
    messages: [], system: '', options: { thinking: true, search: true },
  })))
  assert.deepEqual(received.filter(event => event.thinkingMs !== undefined), [{ thinkingMs: 930 }])
})
