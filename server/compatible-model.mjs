import { lookup } from 'node:dns/promises'
import { request as requestHTTP } from 'node:http'
import { request as requestHTTPS } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { createParser } from 'eventsource-parser'
import { HttpError } from './util.mjs'

const reserved = new BlockList()
for (const [subnet, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) reserved.addSubnet(subnet, prefix, 'ipv4')
for (const [subnet, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
]) reserved.addSubnet(subnet, prefix, 'ipv6')
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')

const httpOrigins = new Set((process.env.COMPATIBLE_HTTP_ORIGINS ?? '').split(',').map(origin => origin.trim()).filter(Boolean))
const httpsIPOrigins = new Set((process.env.COMPATIBLE_HTTPS_IP_ORIGINS ?? '').split(',').map(origin => origin.trim()).filter(Boolean))
const publicGateways = process.env.COMPATIBLE_PUBLIC_GATEWAYS === '1'

export function compatibleBase(value, allowPlainHttp = false) {
  let url
  try {
    url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.port === '0' || url.username || url.password || url.search || url.hash ||
        !/^\/[a-z0-9_./~-]*$/i.test(url.pathname)) throw new Error()
  } catch {
    throw new HttpError(400, '请输入有效的公网 API 地址，可包含 /v1 等网关路径。')
  }
  const address = url.hostname.replace(/^\[|\]$/g, '')
  const family = isIP(address)
  const plainHttp = url.protocol === 'http:'
  if (!family && !address.replace(/\.$/, '').includes('.')) throw new HttpError(400, '请输入公网域名或公网 IP 地址。')
  if (plainHttp && !publicGateways && !httpOrigins.has(url.origin)) throw new HttpError(400, '该地址未开放 HTTP 接入，请使用 HTTPS 地址。')
  // Node connects to an IP literal directly, without calling the DNS lookup hook.
  if (family && !publicAddress({ address, family })) throw new HttpError(400, '第三方接口必须使用公网地址。')
  if (plainHttp && !allowPlainHttp) throw new HttpError(400, '这个地址使用明文 HTTP，请先确认后再连接。')
  if (!plainHttp && !publicGateways && (url.port || family || address.endsWith('.')) &&
      !(family && httpsIPOrigins.has(url.origin))) {
    throw new HttpError(400, '请使用标准 HTTPS 域名，或填写已开通的 HTTPS IP 网关地址。')
  }
  return url.origin + url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')
}

function publicAddress({ address, family }) {
  if (isIP(address) !== family) return false
  return family === 4 ? !reserved.check(address, 'ipv4')
    : globalV6.check(address, 'ipv6') && !reserved.check(address, 'ipv6')
}

async function upstream(connection, body, signal) {
  const url = new URL(compatibleBase(connection.baseURL, connection.allowPlainHttp) + '/chat/completions')
  const secure = url.protocol === 'https:'
  const request = secure ? requestHTTPS : requestHTTP
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: 'POST', agent: false, signal, maxHeaderSize: 16384,
      ...(secure && { rejectUnauthorized: true }),
      headers: {
        Authorization: 'Bearer ' + connection.key, 'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json', 'Accept-Encoding': 'identity',
        'Content-Length': Buffer.byteLength(body),
      },
      lookup(name, options, callback) {
        // The socket connects using these exact results, without resolving the name again.
        lookup(name, { all: true, order: 'ipv4first' }).then(addresses => {
          if (!addresses.length || addresses.some(address => !publicAddress(address))) {
            callback(new HttpError(400, '第三方接口必须解析到公网地址。'))
          } else if (options.all) callback(null, addresses)
          else callback(null, addresses[0].address, addresses[0].family)
        }, callback)
      },
    }, resolve)
    req.once('error', error => reject(signal?.aborted ? signal.reason
      : error instanceof HttpError ? error : new HttpError(502, '暂时无法连接第三方 API，请检查地址或稍后重试。')))
    req.end(body)
  })
}

async function responseText(response, limit) {
  let total = 0
  const decoder = new TextDecoder()
  let text = ''
  for await (const chunk of response) {
    total += chunk.length
    if (total > limit) throw new HttpError(502, '第三方 API 返回大小超过上限。')
    text += decoder.decode(chunk, { stream: true })
  }
  return text + decoder.decode()
}

function parse(value) {
  try { return JSON.parse(value) }
  catch { throw new HttpError(502, '第三方 API 返回了无法识别的响应。') }
}

async function send(connection, body, outputLimit, signal) {
  let response = await upstream(connection, JSON.stringify({ ...body, max_tokens: outputLimit }), signal)
  if (response.statusCode === 400) {
    const error = await responseText(response, 16384)
    if (/max_completion_tokens/i.test(error) && /max_tokens/i.test(error)) {
      response = await upstream(connection, JSON.stringify({ ...body, max_completion_tokens: outputLimit }), signal)
    }
  }
  const code = response.statusCode
  if (code === 200) return response
  response.destroy()
  if (code === 401 || code === 403) throw new HttpError(422, '第三方 API Key 无效，或当前 Key 没有模型权限。')
  if (code === 404) throw new HttpError(422, '第三方接口或模型不存在，请核对 Base URL 和模型名。')
  if (code === 402) throw new HttpError(402, '第三方 API 可用余额不足。')
  if (code === 429 || code >= 500) throw new HttpError(503, '第三方 API 暂时繁忙或已限流。')
  if (code >= 300 && code < 400) throw new HttpError(422, '第三方 API 地址发生跳转，请填写最终地址。')
  throw new HttpError(422, '第三方 API 拒绝了请求，请核对模型名和接口兼容性。')
}

function normalizedUsage(value) {
  return { input_tokens: value?.prompt_tokens, output_tokens: value?.completion_tokens }
}

function stopReason(reason) {
  if (reason === 'content_filter') return 'refusal'
  return reason === 'length' ? 'max_tokens' : 'end_turn'
}

function contentText(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text).join('')
  return ''
}

function responseParts(choice, delta) {
  const message = delta ? choice?.delta : choice?.message
  return { text: contentText(message?.content), thinking: contentText(message?.reasoning_content ?? message?.reasoning) }
}

export async function* streamCompatible(connection, { messages, system, signal, outputLimit, continuation, thinking }) {
  const history = messages.filter(message => ['user', 'assistant'].includes(message.role))
    .map(({ role, content }) => ({
      role,
      content: role === 'user' && Array.isArray(content) && content.some(part => part.type === 'image_url')
        ? content.filter(part => ['text', 'image_url'].includes(part.type))
        : contentText(content) || '（该条消息包含历史附件）',
    }))
  if (continuation) history.push({ role: 'user', content: '从上一条回复结束的地方继续。只输出新增内容。' })
  const response = await send(connection, {
    model: connection.model, stream: true,
    ...(connection.kind === 'platform-compatible' && { stream_options: { include_usage: true } }),
    ...(thinking !== undefined && { thinking: { type: thinking ? 'enabled' : 'disabled' } }),
    messages: [...(system ? [{ role: 'system', content: system }] : []), ...history],
  }, outputLimit, signal)
  if (!String(response.headers['content-type']).includes('text/event-stream')) {
    const payload = parse(await responseText(response, 4 * 1024 * 1024))
    const choice = payload?.choices?.[0]
    const { text, thinking } = responseParts(choice, false)
    const stop = stopReason(choice?.finish_reason)
    if (stop === 'refusal') yield { refused: true }
    else {
      if (!text && !thinking) throw new HttpError(502, '第三方 API 未返回可显示的回复。')
      if (thinking) yield { kind: 'thinking', delta: thinking }
      if (text) yield { kind: 'text', delta: text }
    }
    yield { done: true, stop, usage: normalizedUsage(payload.usage) }
    return
  }

  const pending = []
  const parser = createParser({ onEvent: event => pending.push(event.data) })
  const decoder = new TextDecoder()
  let size = 0, stop, usage, received = false, done = false
  for await (const chunk of response) {
    size += chunk.length
    if (size > 4 * 1024 * 1024) throw new HttpError(502, '第三方 API 返回大小超过上限。')
    parser.feed(decoder.decode(chunk, { stream: true }))
    for (const data of pending.splice(0)) {
      if (data === '[DONE]') {
        done = true
        break
      }
      const payload = parse(data)
      if (payload?.error) throw new HttpError(502, '第三方 API 在生成过程中返回了错误。')
      if (payload.usage) { usage = normalizedUsage(payload.usage); yield { usage } }
      const choice = payload?.choices?.[0]
      const { text, thinking } = responseParts(choice, true)
      if (choice?.finish_reason) stop = stopReason(choice.finish_reason)
      if (stop === 'refusal') {
        yield { refused: true }
        yield { done: true, stop, usage: usage ?? {} }
        return
      }
      received ||= !!(text || thinking)
      if (thinking) yield { kind: 'thinking', delta: thinking }
      if (text) yield { kind: 'text', delta: text }
    }
    if (done) break
  }
  if (!received || !(done || stop)) throw new HttpError(502, '第三方 API 回复不完整，可以重试。')
  yield { done: true, stop: stop ?? 'end_turn', usage: usage ?? {} }
}

export async function verifyCompatible(connection, thinking) {
  try {
    const events = await Array.fromAsync(streamCompatible(connection, {
      messages: [{ role: 'user', content: 'Reply with OK.' }], outputLimit: 32, thinking, signal: AbortSignal.timeout(15000),
    }))
    if (!events.some(event => event.kind === 'text' || event.kind === 'thinking')) {
      throw new HttpError(422, '第三方模型未返回有效的测试回复。')
    }
  } catch (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      throw new HttpError(504, '第三方 API 验证超时，请稍后重试。')
    }
    throw error
  }
}
