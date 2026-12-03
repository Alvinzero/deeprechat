import { createParser } from 'eventsource-parser'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { storyPath, roleAt, readable } from '../shared/conversation.mjs'
import { attachmentSpec } from '../shared/attachment-formats.mjs'
import { locatedCitation, webToolEvent } from '../shared/reply-process.mjs'
import { streamCompatible } from './compatible-model.mjs'
import { boundedInt, HttpError, shaDay } from './util.mjs'

const credentials = new AsyncLocalStorage()
const platformKey = process.env.DEEPSEEK_API_KEY?.trim()
export const platformGateway = process.env.PLATFORM_MODEL_KEY && process.env.PLATFORM_MODEL_URL && process.env.PLATFORM_MODEL_NAME
  ? { kind: 'platform-compatible', key: process.env.PLATFORM_MODEL_KEY, baseURL: process.env.PLATFORM_MODEL_URL, model: process.env.PLATFORM_MODEL_NAME }
  : undefined
const trialKey = process.env.DEEPSEEK_STORY_TRIAL_KEY?.trim()
export const storyTrialReady = !!trialKey
export const storyTrial = () => currentConnection()?.kind === 'story-trial'
export const withStoryTrial = work => withModelKey({ kind: 'story-trial', key: trialKey }, work)
const currentConnection = () => credentials.getStore()
export const guestConnection = { kind: 'guest' }
const providerKey = () => currentConnection() === guestConnection ? null : storyTrial() ? currentConnection().key : currentConnection() ?? platformKey
export const compatibleModel = () => ['compatible','platform-compatible'].includes(currentConnection()?.kind)
export function verifiedCompatibleModel(connection) {
  if (connection?.model !== 'deepseek-v4.1-flash' || !platformGateway) return false
  // A model name alone cannot identify the gateway capabilities.
  const platformBase = platformGateway.baseURL.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')
  return connection.baseURL === platformBase || connection === platformGateway
}
export function modelTools() {
  const native = !compatibleModel()
  // This gateway/model pair also accepts inline image_url parts on Chat Completions.
  const verified = verifiedCompatibleModel(currentConnection())
  return { thinking: native || verified, search: native, attachments: native ? 'official' : verified ? 'image-text' : 'text' }
}
export const savedDeepSeekKey = payload => payload?.official?.key ?? payload?.key
export const credentialId = key => key ? createHash('sha256').update(key).digest('hex') : null
export const modelCredential = () => compatibleModel() ? null : credentialId(providerKey())
export const platformCredential = () => credentialId(platformKey)
export const withModelKey = (key, work) => credentials.run(key, work)
export const modelMode = () => providerKey() ? 'live' : 'demo'
export const modelSource = () => !providerKey() ? 'demo' : storyTrial() || currentConnection()?.kind === 'platform-compatible' ? 'platform' : currentConnection() ? 'personal' : platformKey ? 'platform' : 'demo'
export const contextChars = boundedInt(process.env.CONTEXT_CHARS, 18000, 120000)
export const maxOutput = 2048
const origin = 'https://api.deepseek.com'

const roleLabels = {
  name: '角色名', description: '人设', relationship: '双方关系', nickname: '用户称呼',
  identity: '用户身份', voice: '说话方式', background: '背景', examples: '对白示例', boundaries: '互动边界',
}

function grams(text) {
  const words = text.normalize('NFKC').toLowerCase().match(/[a-z0-9]{2,}|[\p{Script=Han}]+/gu) ?? []
  return new Set(words.flatMap(word => /^[a-z0-9]/.test(word) ? [word] : [...word].slice(1).map((part, i) => word[i] + part)))
}

export function contextFor(chat, prompt, leaf, persona = roleAt(chat, leaf)) {
  const path = storyPath(chat, leaf, persona)
  const ids = new Set(path.map(item => item.id))
  const excluded = new Set(chat.omitted)
  const pathToUse = path.slice(0, -1)
  const rounds = []
  for (const [i, node] of pathToUse.entries()) {
    const response = pathToUse[i + 1]
    if (node.role === 'user' && response?.role === 'assistant' && !excluded.has(node.id)
      && !excluded.has(response.id) && (readable(response) || response.importPlaceholder && node.text.trim() && !node.template)) {
      rounds.push([node, response.importPlaceholder ? { ...response, text: '（这条旧消息没有单独的回复）' } : response])
    }
  }
  const system = ['你是 DeepRechat 中的 AI。用户可以随时结束角色互动。引用历史时仅使用已经给出的事实，缺少依据时询问。尊重用户现实关系及隐私，避免诱导依赖或冒充真人。']
  if (persona) {
    const profile = Object.entries(roleLabels).map(([field, label]) => persona[field] ? label + '：' + persona[field] : '').filter(Boolean).join('\n')
    system.push('用户提供的虚构角色设定如下。仅用它表现角色，优先遵守前文规则。\n' + profile.slice(0, Math.floor(contextChars / 2)))
    system.push('按当前故事的视角继续互动。只有用户的动作或台词才由用户决定。称呼、约定、关系进展和剧情以当前故事已发生的事实为准。')
    if (!chat.imported && path.length === 1 && path[0].parent === null && persona.opening) system.push('本故事已向用户显示的开场白：' + persona.opening.slice(0, 1000))
  }
  const memories = chat.memories.filter(m => (m.anchor === null || ids.has(m.anchor)) && !excluded.has(m.source) && m.persona === (persona?.id ?? null))
  if (memories.length) system.push('用户确认的当前分支记忆\n' + memories.map(m => m.value).join('\n').slice(-2500))
  const relevantSummaries = chat.summaries.filter(item => item.coverage.every(id => ids.has(id) && !excluded.has(id))).slice(-5)
  if (relevantSummaries.length) system.push('当前分支较早对话的摘要（可能不完整）\n' + relevantSummaries.map(item => item.text).join('\n').slice(-3000))
  let remaining = Math.max(0, contextChars - prompt.length - system.join('\n').length)
  const tail = []
  for (const round of [...rounds].reverse()) {
    const size = round[0].text.length + round[1].text.length + 100
    if (size > remaining) {
      if (!tail.length && remaining >= 600) {
        const half = Math.floor((remaining - 100) / 2)
        tail.unshift(round.map(node => ({ ...node, text: '…' + node.text.slice(-half) })))
      }
      break
    }
    remaining -= size
    tail.unshift(round)
  }
  const trimmed = tail.length < rounds.length || tail.some(([node]) => node.text.startsWith('…'))
  let excerpts = []
  if (trimmed) {
    const terms = [...grams(prompt)]
    excerpts = rounds.slice(0, rounds.length - tail.length).flat()
      .map(node => {
        const fragments = node.text.split(/\n|(?<=[。！？!?])/u)
        let best = { score: 0 }
        for (const fragment of fragments) {
          const sample = fragment.slice(0, 2000)
          const values = grams(sample)
          const matches = terms.filter(term => values.has(term))
          if (matches.length > best.score) {
            const offset = Math.max(0, sample.indexOf(matches[0]) - 90)
            best = { id: node.id, score: matches.length + (node.role === 'assistant' ? 0.1 : 0), text: sample.slice(offset, offset + 340) }
          }
        }
        return best
      }).filter(item => item.score > 0).sort((a,b) => b.score - a.score).slice(0, 4)
    if (excerpts.length) system.push('检索到的旧对话原文，仅供参考\n' + excerpts.map(item => item.text).join('\n'))
  }
  return { system: system.join('\n\n'), tail: tail.flat(), excerpts, trimmed, path }
}

function historicalBlocks(reply) {
  if (reply.apiBlocks?.length) {
    const signedReads = new Set(reply.apiBlocks.filter(block => block.type === 'web_fetch_tool_result' && block.kind === 'read_link' && block.signature)
      .map(block => block.tool_use_id))
    const blocks = reply.apiBlocks.filter(block => block.type === 'text' ||
      (block.kind === 'read_link' && signedReads.has(block.type === 'server_tool_use' ? block.id : block.tool_use_id)))
      .map(block => block.type === 'text' ? { type: 'text', text: block.text } : block)
    if (blocks.some(block => block.kind === 'read_link')) return blocks
  }
  return reply.text
}

const chinaWeekday = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', weekday: 'long' })

export function modelMessages(context, user, fileBlocks, continuation, date = new Date()) {
  const history = context.tail.map(node => ({
    role: node.role,
    content: node.role === 'assistant' ? historicalBlocks(node) : node.text ||
      (node.sourceId !== undefined && !node.files?.length ? '（原始提问未保留）' : '（该条消息包含附件）'),
  }))
  const prompt = user.text || (compatibleModel() && fileBlocks.length ? '请简要说明附件的内容。' : '')
  const content = prompt ? [...fileBlocks, { type: 'text', text: prompt }] : fileBlocks
  history.push(
    { role: 'latest_reminder', content: [shaDay(date), chinaWeekday.format(date), '', 'Web', '中文'].join(',') },
    { role: 'user', content },
  )
  if (continuation) history.push({ role: 'assistant', content: continuation })
  return history
}

async function request(path, options = {}) {
  if (compatibleModel()) throw new HttpError(409, '这项能力需要使用官方 DeepSeek API。')
  const key = providerKey()
  if (!key) throw new HttpError(409, '请先在设置中连接 DeepSeek。')
  let response
  try {
    response = await fetch(origin + path, {
      ...options, redirect: 'error', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', ...options.headers },
    })
  } catch (error) {
    if (options.signal?.aborted) throw error
    throw new HttpError(502, '暂时无法连接模型，请重试。')
  }
  if (!response.ok) {
    if (response.status === 404) throw new HttpError(404, '模型服务未找到对应资源。')
    if (response.status === 402) throw new HttpError(402, modelSource() === 'personal'
      ? 'DeepSeek 开放平台余额不足，请检查个人账户。' : '站点的模型余额不足，历史仍可查看。')
    if (response.status === 429 || response.status >= 500) throw new HttpError(503, '模型服务繁忙，请稍后重试。')
    if (response.status === 401 || response.status === 403) throw new HttpError(503, modelSource() === 'personal'
      ? '当前 API Key 无效或权限不足，请在设置中更换。' : '模型服务的授权需要更新。')
    const label = (await response.text()).slice(0, 1200)
    if (/Content Exists Risk/i.test(label)) throw new HttpError(422, '内容未通过服务的安全检查。')
    throw new HttpError(422, '模型未能处理本次输入。请检查附件或缩短消息。')
  }
  return response
}

export async function verifyModelKey(candidate) {
  let response
  try {
    response = await fetch(origin + '/models', {
      headers: { Authorization: 'Bearer ' + candidate },
      redirect: 'error', signal: AbortSignal.timeout(12_000),
    })
  } catch {
    throw new HttpError(502, '暂时无法连接 DeepSeek，请稍后重试。')
  }
  if (response.status === 401 || response.status === 403) throw new HttpError(422, 'DeepSeek 拒绝了这把 Key，请核对后重试。')
  if (!response.ok) throw new HttpError(502, 'DeepSeek 暂时无法完成连接验证，请稍后重试。')
  const data = await response.json().catch(() => null)
  if (!Array.isArray(data?.data)) throw new HttpError(502, 'DeepSeek 返回的模型列表无法识别。')
  if (!data.data.some(item => item?.id === 'deepseek-flash')) {
    throw new HttpError(422, '此 Key 暂无 deepseek-flash 模型权限。')
  }
}

export async function uploadModelFile(meta, bytes, signal) {
  const form = new FormData()
  if (!meta.image) {
    const purpose = attachmentSpec(meta.name)?.purpose ?? 'text_recognition'
    form.append('purpose', purpose === 'text_recognition' && meta.layout ? 'rich_layout_recognition' : purpose)
  }
  form.append('file', new Blob([bytes], { type: meta.type }), meta.name)
  const response = await request('/anthropic/v1/files', { method: 'POST', body: form, signal,
    headers: { 'anthropic-beta': 'files-api-2025-04-14' } })
  const { id } = await response.json()
  if (typeof id !== 'string' || !id) throw new HttpError(502, '文件解析返回无效，请重试。')
  return id
}

export async function deleteModelFile(id) {
  if (providerKey()) await request('/anthropic/v1/files/' + encodeURIComponent(id), {
    method: 'DELETE', signal: AbortSignal.timeout(12000), headers: { 'anthropic-beta': 'files-api-2025-04-14' },
  })
}

export async function* streamModel({ messages, system, options, title, signal, mock, outputLimit = maxOutput, continuation }) {
  if (compatibleModel()) {
    yield* streamCompatible(currentConnection(), { messages, system, signal, outputLimit, continuation,
      thinking: modelTools().thinking ? options.thinking === true : undefined })
    return
  }
  if (!providerKey()) {
    if (options.search || options.urls) yield { step: '模拟模式 · 未访问互联网' }
    const reply = mock
    for (let i = 0; i < reply.length; i += 11) {
      await sleep(34, undefined, { signal })
      yield { delta: reply.slice(i, i + 11), kind: 'text' }
    }
    yield { done: true, stop: 'end_turn', usage: {} }
    return
  }
  const tools = [
    ...(options.search ? [{ type: 'deepseek_web_search' }] : []),
    ...(options.urls ? [{ type: 'deepseek_read_url' }] : []),
  ].map(tool => ({ ...tool, name: tool.type }))
  const instructions = options.search
    ? system + '\n\n当用户明确要求联网查询，或询问今天及最新消息时，优先用联网搜索核实并引用相关来源。无法核实时明确说明，避免把旧消息当成今天的消息。使用 Markdown 组织长答复，适合时可在主题标题前使用一个相关的 emoji，正式或敏感主题用纯文字。'
    : system
  const upstream = await request('/anthropic/v1/messages', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json', 'anthropic-beta': 'files-api-2025-04-14' },
    body: JSON.stringify({ model: 'deepseek-flash', system: instructions, messages, stream: true,
      max_tokens: outputLimit, thinking: { type: options.thinking ? 'enabled' : 'disabled' },
      safety_check: { level: 'high' }, ...(tools.length ? { tools } : {}), ...(title ? { title: { enabled: true } } : {}),
    }),
  })
  const blocks = []
  const textStarts = new Map()
  let answerLength = 0
  let usage = {}
  let stop
  let generatedTitle
  const thinkingStarts = new Map()
  let thinkingMs = 0
  let sawThinking = false
  let reportedThinkingMs
  const finishThinkingBlock = index => {
    const started = thinkingStarts.get(index)
    if (started === undefined) return
    thinkingMs += performance.now() - started
    thinkingStarts.delete(index)
  }
  const thinkingTime = () => {
    const elapsed = Math.round(thinkingMs)
    if (!sawThinking || reportedThinkingMs === elapsed) return
    reportedThinkingMs = elapsed
    return { thinkingMs: elapsed }
  }
  const queue = []
  const parser = createParser({ onEvent: event => { if (event.data !== '[DONE]') queue.push(JSON.parse(event.data)) } })
  const decoder = new TextDecoder()
  for await (const bytes of upstream.body) {
    parser.feed(decoder.decode(bytes, { stream: true }))
    for (const event of queue.splice(0)) {
      switch (event.type) {
        case 'message_start':
          usage = { ...usage, ...event.message?.usage }
          yield { usage }
          break
        case 'content_block_start': {
          const block = event.content_block
          blocks[event.index] = block
          for (const index of thinkingStarts.keys()) finishThinkingBlock(index)
          if (block.type === 'text') {
            textStarts.set(event.index, answerLength)
            answerLength += (block.text ?? '').length
            for (const item of block.citations ?? []) {
              const citation = locatedCitation(item, block.text ?? '', textStarts.get(event.index))
              if (citation) yield { citation }
            }
            if (block.text) {
              const timing = thinkingTime()
              if (timing) yield timing
              yield { delta: block.text, kind: 'text' }
            }
          } else if (block.type === 'thinking') {
            sawThinking = true
            thinkingStarts.set(event.index, performance.now())
            if (block.thinking) yield { delta: block.thinking, kind: 'thinking' }
          } else {
            const tool = webToolEvent(block)
            if (tool) yield { tool }
          }
          break
        }
        case 'content_block_delta': {
          const block = blocks[event.index]
          if (!block) break
          const delta = event.delta
          if (delta.type === 'text_delta' || delta.type === 'thinking_delta') {
            const kind = delta.type === 'text_delta' ? 'text' : 'thinking'
            block[kind] = (block[kind] ?? '') + delta[kind]
            if (kind === 'text' && delta.text) {
              answerLength += delta.text.length
              const timing = thinkingTime()
              if (timing) yield timing
            }
            yield { delta: delta[kind], kind }
          } else if (delta.type === 'citations_delta') {
            block.citations = [...(block.citations ?? []), delta.citation]
            const citation = locatedCitation(delta.citation, block.text ?? '', textStarts.get(event.index) ?? 0, true)
            if (citation) yield { citation }
          } else if (delta.type === 'signature_delta') block.signature = (block.signature || '') + delta.signature
          break
        }
        case 'content_block_stop': {
          finishThinkingBlock(event.index)
          const block = blocks[event.index]
          if (block?.type === 'text') {
            for (const item of block.citations ?? []) {
              const citation = locatedCitation(item, block.text ?? '', textStarts.get(event.index))
              if (citation) yield { citation }
            }
          }
          break
        }
        case 'message_delta':
          usage = { ...usage, ...event.usage }
          yield { usage }
          stop = event.delta?.stop_reason
          generatedTitle = event.delta?.title ?? generatedTitle
          if (stop === 'refusal') yield { refused: true }
          break
        case 'error':
          throw new HttpError(502, '模型连接中断，可重试当前消息。')
        case 'message_stop': {
          for (const index of thinkingStarts.keys()) finishThinkingBlock(index)
          const timing = thinkingTime()
          if (timing) yield timing
          yield { done: true, stop, usage, generatedTitle, blocks: blocks.filter(Boolean) }
          return
        }
      }
    }
  }
  throw new HttpError(502, '模型回复中断，可重试当前消息。')
}

export function demoReply(context, user, persona) {
  const history = context.tail.filter(node => node.role === 'assistant')
  const clue = context.excerpts[0]?.text ?? history.at(-1)?.text
  const greeting = persona?.nickname ? persona.nickname + '，' : ''
  if (clue) {
    const previous = clue.replace(/^> /gm, '').slice(0, 190)
    return greeting + '我看到这段对话留下了这句：\n\n> ' + previous.replace(/\n/g, '\n> ') +
      '\n\n我们可以从这里接下去。' + (context.excerpts.length ? '我找到了前面的相关片段。' : '')
  }
  if (user.files?.length) return '附件已保存在这段对话中。接入真实模型后，可以根据附件内容回答。'
  if (persona) return greeting + '我在。今天想从哪里聊起？'
  return '你发来的是：\n\n> ' + user.text.slice(0, 220).replace(/\n/g, '\n> ') +
    '\n\n当前是本地模拟模式。你可以试用消息分支、角色和历史导入。'
}

export async function speechToText(bytes, format, signal) {
  const body = new FormData()
  body.append('file', new Blob([bytes], { type: format === 'wav' ? 'audio/wav' : 'audio/ogg' }), 'voice.' + format)
  const response = await request('/v1/tools/asr', { method: 'POST', body, signal,
    headers: { Authorization: 'Bearer ' + providerKey() } })
  const result = await response.json()
  if (typeof result.text !== 'string') throw new HttpError(502, '语音识别返回无效。')
  return result
}

export async function textToSpeech(content, voice, signal) {
  return request('/v1/tools/tts', { method: 'POST', signal,
    headers: { Authorization: 'Bearer ' + providerKey(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: content, voice_id: voice, format: 'wav', filter_markdown: true }) })
}
