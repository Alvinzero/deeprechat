export function webLink(url, title) {
  try {
    const address = new URL(url)
    if (!['https:', 'http:'].includes(address.protocol) || address.username || address.password || url.length > 2000) return null
    return { url, title: typeof title === 'string' ? title.trim().slice(0, 500) : '' }
  } catch {
    return null
  }
}

export function sourceIcon(url) {
  try {
    const address = new URL(url)
    if (address.origin === 'https://cdn.deepseek.com' && !address.username && !address.password &&
      /^\/site-icons\/[a-z0-9.-]+$/i.test(address.pathname) && !address.search && !address.hash) return address.href
  } catch {}
}

function searchLink(item) {
  const link = webLink(item.url, item.title)
  if (!link) return null
  const icon = sourceIcon(item.site_icon)
  const site = typeof item.site_name === 'string' ? item.site_name.trim().slice(0, 120) : ''
  const snippet = typeof item.snippet === 'string' ? item.snippet.trim().slice(0, 600) : ''
  return { ...link, ...(icon && { icon }), ...(site && { site }), ...(snippet && { snippet }) }
}

export function webToolEvent(block) {
  if (block.type === 'server_tool_use' && ['deepseek_web_search', 'deepseek_read_url'].includes(block.name)) {
    const input = block.input ?? {}
    const action = ['search', 'open_page', 'find_in_page', 'read_link'].includes(input.action)
      ? input.action : block.name === 'deepseek_read_url' ? 'read_link' : 'search'
    const queries = Array.isArray(input.queries) ? input.queries.filter(query => typeof query === 'string')
      .map(query => query.trim().slice(0, 200)).filter(Boolean).slice(0, 12) : []
    const pattern = typeof input.pattern === 'string' ? input.pattern.slice(0, 200) : ''
    const target = webLink(input.url)?.url
    return { id: block.id, kind: action === 'search' ? 'search' : 'read', state: 'pending', links: [], action,
      ...(queries.length && { queries }), ...(pattern && { pattern }), ...(target && { target }) }
  }
  if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
    const links = block.content.filter(item => item?.type === 'web_search_result')
      .map(searchLink).filter(Boolean)
    const failed = block.content.some(item => item?.type === 'web_search_tool_result_error')
    return { id: block.tool_use_id, kind: 'search', state: failed ? 'failed' : 'done', links }
  }
  if (block.type === 'web_fetch_tool_result' && block.content) {
    const result = block.content
    const link = result.type === 'web_fetch_result' ? webLink(result.url, result.content?.title) : null
    return { id: block.tool_use_id, kind: 'read', state: result.type === 'web_fetch_result' ? 'done' : 'failed', links: link ? [link] : [] }
  }
}

function addTool(process, tool) {
  if (typeof tool.id !== 'string' || !tool.id || tool.id.length > 160) return process
  const index = process.findIndex(entry => entry.id === tool.id)
  if (index < 0) return [...process, tool]
  const previous = process[index]
  const links = [...new Map([...previous.links, ...tool.links].map(link => [link.url, link])).values()]
  return process.with(index, { ...previous, ...tool, state: links.length ? 'done' : tool.state, links })
}

export function applyReplyEvent(reply, event) {
  if (event.filesReady) return { ...reply, filePending: undefined }
  if (event.refused) {
    return { ...reply, text: '', thinking: '', process: [], thinkingMs: undefined, citations: [], searchSteps: [], status: 'refused' }
  }
  if (event.kind === 'thinking' && event.delta) {
    const process = reply.process ?? []
    const last = process.at(-1)
    const entry = { kind: 'thinking', text: (last?.kind === 'thinking' ? last.text : '') + event.delta }
    return { ...reply, thinking: (reply.thinking ?? '') + event.delta,
      process: last?.kind === 'thinking' ? process.with(-1, entry) : [...process, entry] }
  }
  if (event.kind === 'text' && event.delta) return { ...reply, text: reply.text + event.delta }
  if (event.tool) return { ...reply, process: addTool(reply.process ?? [], event.tool) }
  if (event.citation) {
    const citations = reply.citations ?? []
    if (citations.some(item => item.url === event.citation.url && item.offset === event.citation.offset)) return reply
    return { ...reply, citations: [...citations, event.citation] }
  }
  if (event.step) return { ...reply, searchSteps: [...(reply.searchSteps ?? []), event.step] }
  if (event.thinkingMs !== undefined) return { ...reply, thinkingMs: event.thinkingMs }
  return reply
}

export function replyProcess(reply) {
  if (reply.process && (!reply.apiBlocks?.length || reply.process.every(entry => entry.kind === 'thinking' || entry.action))) {
    return reply.process
  }
  // Recover action and source metadata from older saved DeepSeek replies.
  let restored
  for (const block of reply.apiBlocks ?? []) {
    if (!block) continue
    if (block.type === 'thinking' && block.thinking) {
      restored = applyReplyEvent(restored ?? {}, { kind: 'thinking', delta: block.thinking })
    } else {
      const tool = webToolEvent(block)
      if (tool) restored = applyReplyEvent(restored ?? {}, { tool })
    }
  }
  return restored?.process ?? reply.process ?? (reply.thinking ? [{ kind: 'thinking', text: reply.thinking }] : [])
}

export function groupReplyProcess(process) {
  const groups = []
  for (const entry of process) {
    if (entry.kind === 'thinking') {
      groups.push(entry)
      continue
    }
    const action = entry.action ?? (entry.kind === 'search' ? 'search' : 'open_page')
    const last = groups.at(-1)
    if (last?.action === action) last.calls.push(entry)
    else groups.push({ kind: entry.kind, action, id: entry.id, calls: [entry] })
  }
  return groups
}

export function archivedReplyProcess(message) {
  if (message.role !== 'ASSISTANT' || message.status === 'CONTENT_FILTER') return {}
  const actions = { TOOL_SEARCH: 'search', TOOL_OPEN: 'open_page', TOOL_FIND: 'find_in_page', READ_LINK: 'read_link' }
  const process = []
  let thinkingMs = 0
  let timed = true
  let hasThought = false
  for (const [index, fragment] of message.fragments.entries()) {
    if (fragment.type === 'THINK' && fragment.content.trim()) {
      hasThought = true
      const seconds = fragment.elapsed_secs
      if (Number.isFinite(seconds) && seconds >= 0) thinkingMs += seconds * 1000
      else timed = false
      process.push({ kind: 'thinking', text: fragment.content })
      continue
    }
    if (!Object.hasOwn(actions, fragment.type)) continue
    const action = actions[fragment.type]
    const candidates = action === 'search' || action === 'read_link' ? fragment.results
      : action === 'open_page' && fragment.status === 'FINISHED' ? [fragment] : []
    const links = candidates.map(searchLink).filter(Boolean).slice(0, 1000)
    const state = fragment.status === 'WIP' ? 'pending'
      : ['FAILED', 'NO_RESULT'].includes(fragment.status) ? 'failed' : 'done'
    const entry = { id: 'archive-' + message.id + '-' + index, kind: action === 'search' ? 'search' : 'read', action, state, links }
    if (action === 'find_in_page' && fragment.pattern) entry.pattern = fragment.pattern.slice(0, 200)
    process.push(entry)
  }
  return { process: process.slice(0, 1000),
    options: { thinking: message.thinking_enabled, search: message.search_enabled, urls: false },
    ...(hasThought && timed && Number.isSafeInteger(Math.round(thinkingMs)) && { thinkingMs: Math.round(thinkingMs) }) }
}

export function locatedCitation(item, text, base, streamed = false) {
  const link = webLink(item?.url, item?.title)
  if (!link) return null
  const quoted = typeof item.cited_text === 'string' ? item.cited_text.trimEnd() : ''
  const start = quoted ? text.lastIndexOf(quoted) : -1
  const length = start >= 0 ? start + quoted.length : !quoted && streamed ? text.trimEnd().length : 0
  return { ...link, ...(length && { offset: base + length }) }
}

export function answerSources(reply) {
  const known = new Map()
  for (const step of replyProcess(reply)) {
    for (const source of step.links ?? []) {
      const previous = known.get(source.url) ?? {}
      known.set(source.url, { ...previous, ...source, title: source.title || previous.title })
    }
  }

  const textBlocks = reply.apiBlocks?.filter(block => block.type === 'text') ?? []
  const events = [...(reply.citations ?? [])]
  if (textBlocks.map(block => block.text).join('') === reply.text) {
    let base = 0
    for (const block of textBlocks) {
      for (const item of block.citations ?? []) {
        const citation = locatedCitation(item, block.text, base)
        if (citation) events.push(citation)
      }
      base += block.text.length
    }
  }

  const indexed = new Map()
  const marks = new Map()
  for (const item of events) {
    const link = webLink(item?.url, item?.title)
    if (!link) continue
    const meta = known.get(link.url)
    if (!indexed.has(link.url)) {
      const host = new URL(link.url).hostname
      const icon = sourceIcon('https://cdn.deepseek.com/site-icons/' + host)
      indexed.set(link.url, { ...meta, ...link, title: link.title || meta?.title || host,
        icon: meta?.icon || icon, number: indexed.size + 1 })
    }
    if (Number.isInteger(item.offset) && item.offset > 0 && item.offset <= reply.text.length) {
      const indexes = marks.get(item.offset) ?? new Set()
      indexes.add(indexed.get(link.url).number)
      marks.set(item.offset, indexes)
    }
  }
  return { sources: [...indexed.values()], marks: [...marks].map(([offset, indexes]) => ({ offset, indexes: [...indexes] })) }
}
