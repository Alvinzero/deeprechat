const originalFetch = globalThis.fetch
globalThis.fetch = async (url, options) => {
  const endpoint = new URL(url)
  if (endpoint.origin !== 'https://api.deepseek.com') return originalFetch(url, options)
  const key = options.headers['x-api-key'] ?? options.headers.Authorization?.replace('Bearer ', '')
  if (!['sk-local-fixture-a', 'sk-local-fixture-b'].includes(key)) {
    return new Response('{}', { status: 401 })
  }
  if (endpoint.pathname === '/models') return Response.json({ data: [{ id: 'deepseek-flash' }] })
  if (endpoint.pathname === '/anthropic/v1/files') {
    const file = options.body.get('file')
    const expected = /\.(csv|txt|xlsx|epub)$/i.test(file.name) ? 'user_data'
      : /\.(pdf|docx|bmp)$/i.test(file.name) ? 'rich_layout_recognition' : null
    if (options.body.get('purpose') !== expected) return new Response('{}', { status: 400 })
    return Response.json({ id: 'file-fixture-' + key.at(-1) })
  }
  if (endpoint.pathname === '/anthropic/v1/messages') {
    const body = JSON.parse(options.body)
    const attached = body.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
      .filter(part => part.source?.file_id).map(part => part.source.file_id)
    if (attached.some(id => id !== 'file-fixture-' + key.at(-1))) return new Response('{}', { status: 400 })
    const readsLinks = body.tools?.some(tool => tool.type === 'deepseek_read_url')
    const output = '测试模型回复 ' + key.at(-1) + (attached.length ? '（附件已读取）' : '') + (readsLinks ? '（链接已读取）' : '')
    const sources = Array.from({ length: 28 }, (_, i) => ({
      type: 'web_search_result', url: 'https://example.test/news/' + (i + 1),
      title: '本地验收来源 ' + (i + 1), site_name: '示例新闻', snippet: '用于验证搜索来源面板的合成摘要。',
    }))
    const thought = body.thinking.type === 'enabled' && body.tools?.some(tool => tool.type === 'deepseek_web_search') ? [
      { type: 'content_block_start', index: 1, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'thinking_delta', thinking: '需要核对今天的日期和报道。' } },
      { type: 'content_block_stop', index: 1 },
      { type: 'content_block_start', index: 2, content_block: { type: 'server_tool_use', name: 'deepseek_web_search',
        id: 'search-test', kind: 'deep_search', input: { action: 'search', queries: ['今日新闻'] } } },
      { type: 'content_block_start', index: 3, content_block: { type: 'web_search_tool_result',
        tool_use_id: 'search-test', kind: 'deep_search', content: sources } },
      { type: 'content_block_start', index: 4, content_block: { type: 'thinking', thinking: '搜索结果来自多个网页。需要打开其中几篇页面核对标题和日期，再按主题整理。' } },
      { type: 'content_block_stop', index: 4 },
      ...sources.slice(0, 7).map((item, i) => ({ type: 'content_block_start', index: 5 + i, content_block: {
        type: 'server_tool_use', name: 'deepseek_web_search', id: 'open-test-' + i, kind: 'deep_search', input: { action: 'open_page', url: item.url },
      } })),
      ...sources.slice(0, 7).map((item, i) => ({ type: 'content_block_start', index: 12 + 6 - i, content_block: {
        type: 'web_fetch_tool_result', tool_use_id: 'open-test-' + i, kind: 'deep_search',
        content: { type: 'web_fetch_result', url: item.url, content: { title: item.title } },
      } })).reverse(),
      { type: 'content_block_start', index: 19, content_block: { type: 'thinking', thinking: '接下来根据已阅读的网页组织回复。' } },
      { type: 'content_block_stop', index: 19 },
    ] : []
    const reminder = body.messages.at(-2)
    if (thought.length && (reminder?.role !== 'latest_reminder' || !/^\d{4}-\d\d-\d\d,星期[一二三四五六日],,Web,中文$/u.test(reminder.content))) {
      return new Response('{}', { status: 400 })
    }
    const events = [
      { type: 'message_start', message: { usage: { input_tokens: 20 } } },
      ...thought,
      { type: 'content_block_start', index: 20, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 20, delta: { type: 'text_delta', text: thought.length ? '## 🌍 国际新闻\n\n' + output + '。' : output } },
      ...(thought.length ? sources.slice(0, 3).map(source => ({ type: 'content_block_delta', index: 20, delta: {
        type: 'citations_delta', citation: { ...source, cited_text: '## 🌍 国际新闻\n\n' + output + '。' },
      } })) : []),
      { type: 'content_block_stop', index: 20 },
      ...(thought.length ? [
        { type: 'content_block_start', index: 21, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 21, delta: { type: 'text_delta', text: '\n\n- 后续进展已由**原文**确认。' } },
        { type: 'content_block_delta', index: 21, delta: { type: 'citations_delta', citation: { ...sources[5], cited_text: '\n\n- 后续进展已由**原文**确认。' } } },
        { type: 'content_block_stop', index: 21 },
      ] : []),
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 10 } },
      { type: 'message_stop' },
    ]
    const encode = event => 'data: ' + JSON.stringify(event) + '\n\n'
    if (!thought.length) return new Response(events.map(encode).join(''))
    return new Response(new ReadableStream({
      async start(stream) {
        for (const event of events) {
          stream.enqueue(new TextEncoder().encode(encode(event)))
          if (event.type === 'content_block_start') {
            const phase = event.content_block
            const visible = phase.type === 'thinking' || phase.input?.action === 'search'
            await new Promise(resolve => setTimeout(resolve, visible ? 240 : 16))
          }
        }
        stream.close()
      },
    }))
  }
  throw new Error('Unexpected model endpoint in test')
}

// Exercise the compatible adapter without sending keys or chats outside the test process.
const { EventEmitter } = await import('node:events')
const { Readable } = await import('node:stream')
const { syncBuiltinESMExports } = await import('node:module')
const { default: dns } = await import('node:dns/promises')
const { default: http } = await import('node:http')
const { default: https } = await import('node:https')
const lookupDNS = dns.lookup
dns.lookup = async (name, options) => {
  if (name === 'gateway.fixture.test') return [{ address: '93.184.216.34', family: 4 }]
  if (name === 'private.fixture.test') return [{ address: '127.0.0.1', family: 4 }]
  if (name === 'mixed.fixture.test') return [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }]
  return lookupDNS(name, options)
}
const fixtureRequest = (original, protocol) => (url, options, reply) => {
  const fixtureIP = url.hostname === '93.184.216.34'
  if (!fixtureIP && !['gateway.fixture.test', 'private.fixture.test', 'mixed.fixture.test'].includes(url.hostname)) return original(url, options, reply)
  if (url.protocol !== protocol) throw new Error('Wrong transport for fixture')
  if (protocol === 'https:' && options.rejectUnauthorized !== true) throw new Error('Missing TLS verification')
  const req = new EventEmitter()
  const respondTo = text => {
    const records = JSON.parse(text)
    const probe = records.messages.at(-1).content === 'Reply with OK.'
    const siteFlash = records.model === 'deepseek-v4.1-flash'
    const authorized = options.headers.Authorization === 'Bearer sk-compatible-fixture'
    const status = !authorized ? 401 : url.pathname === '/redirect/chat/completions' ? 302
      : url.pathname !== '/team/v1/chat/completions' || !siteFlash && records.model !== 'fixture/text-1' ? 404 : 200
    const respond = (payload, statusCode, headers) => {
      const stream = Readable.from(payload)
      reply(Object.assign(stream, { statusCode, headers }))
    }
    if (status !== 200) {
      return respond([Buffer.from('{}')], status, { 'content-type': 'application/json', location: 'https://private.fixture.test/' })
    }
    const content = records.messages.at(-1).content
    const image = Array.isArray(content) && content.find(part => part.type === 'image_url')
    if (!records.stream || records.messages.some(message => !['user', 'assistant', 'system'].includes(message.role)) ||
      records.messages.slice(0, -1).some(message => typeof message.content !== 'string') ||
      (typeof content !== 'string' && (!siteFlash || !image?.image_url.url.startsWith('data:image/png;base64,')))) {
      throw new Error('Invalid compatible payload')
    }
    const replyText = image
      ? '已收到图片 · ' + content.filter(part => part.type === 'text').map(part => part.text).join('')
      : '第三方回复 · ' + content
    if (siteFlash && (!probe || records.thinking !== undefined) && !fixtureIP && !['enabled', 'disabled'].includes(records.thinking?.type)) {
      throw new Error('Missing platform DeepSeek thinking option')
    }
    const events = [
      ...(!siteFlash || records.thinking?.type === 'enabled'
        ? [{ choices: [{ delta: { reasoning_content: '服务商返回了一段思考。' } }] }] : []),
      { choices: [{ delta: { content: probe ? 'OK' : replyText } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 9 } },
    ]
    respond([...events.map(event => Buffer.from('data: ' + JSON.stringify(event) + '\r\n\r\n')), Buffer.from('data: [DONE]\r\n\r\n')],
      200, { 'content-type': 'text/event-stream; charset=utf-8' })
  }
  req.end = text => {
    if (fixtureIP) return respondTo(text)
    options.lookup(url.hostname, { all: true }, (error, addresses) => {
      if (error) return req.emit('error', error)
      if (addresses[0].address !== '93.184.216.34') throw new Error('Missing prechecked DNS address')
      respondTo(text)
    })
  }
  return req
}
http.request = fixtureRequest(http.request, 'http:')
https.request = fixtureRequest(https.request, 'https:')
syncBuiltinESMExports()
