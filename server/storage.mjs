import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { db, seal, unseal, lockBytes, unlockBytes, one, transaction } from './db.mjs'
import { HttpError, now, text, uuid } from './util.mjs'
import { archiveImageBase64Limit, inspectSession, imageMime, limits } from '../shared/archive.mjs'
import { ancestors, roleAt, storyPath } from '../shared/conversation.mjs'
import { presetRole } from '../shared/preset-roles.mjs'
import { readTranscript, transcriptLimit } from '../shared/transcript.mjs'
import { archivedReplyProcess } from '../shared/reply-process.mjs'
import { coverChange, coverResponse, decodeCover, exportCovers, saveCover } from './covers.mjs'

export const cardFields = z.object({
  name: text(48).min(1), description: text(10000).min(1),
  relationship: text(300).default(''), nickname: text(60).default(''), identity: text(400).default(''),
  voice: text(1000).default(''), opening: text(1600).default(''), examples: text(2200).default(''),
  background: text(3000).default(''), boundaries: text(1200).default(''),
  color: z.enum(['plum', 'fern', 'ember', 'indigo']).default('plum'),
  intimate: z.boolean().default(false),
})

const intimatePersona = /(?:虚拟|AI)(?:男友|女友|伴侣|老公|老婆|恋人|父母)|(?:你|角色|他|她)(?:是|扮演|作为)(?:我|用户)(?:的)?(?:男友|女友|伴侣|老公|老婆|恋人|父母)/iu
export const permitsIntimacy = account => process.env.ENABLE_ADULT_COMPANION === '1' && !!account?.adult_verified_at
export const enforcePersona = (account, persona, prompt = '') => {
  if (!persona) return
  const profile = [persona.description, persona.relationship, persona.identity, persona.opening, persona.examples, prompt].join(' ')
  if ((persona.intimate || intimatePersona.test(profile)) && !permitsIntimacy(account)) {
    throw new HttpError(403, '亲密角色仅对完成成年资格核验的账号开放。')
  }
}

export function freshChat(title = '新对话') {
  return { id: randomUUID(), title, created: now(), updated: now(), current: null, messages: [], bindings: {},
    memories: [], summaries: [], omitted: [], imported: false, status: null, customTitle: false }
}
export async function getChat(conn, owner, id, write = false) {
  const row = await one(conn, 'SELECT payload FROM chats WHERE owner=$1 AND id=$2' + (write ? ' FOR UPDATE' : ''), [owner, uuid.parse(id)])
  if (!row) throw new HttpError(404, '找不到这段对话。')
  return unseal(row.payload)
}
export async function saveChat(conn, owner, chat, touch = false) {
  if (touch) chat.updated = now()
  await conn.query('UPDATE chats SET payload=$3,updated_at=$4 WHERE owner=$1 AND id=$2', [owner, chat.id, seal(chat), chat.updated])
}
export async function insertChat(conn, owner, chat, sourceId = null, fingerprint = null) {
  await conn.query('INSERT INTO chats(owner,id,payload,updated_at,source_id,fingerprint) VALUES($1,$2,$3,$4,$5,$6)',
    [owner, chat.id, seal(chat), chat.updated, sourceId, fingerprint])
}
export async function editChat(owner, id, modify, touch = false) {
  return transaction(async conn => {
    const chat = await getChat(conn, owner, id, true)
    await modify(chat, conn)
    await saveChat(conn, owner, chat, touch)
    return chat
  })
}
const latestCard = card => ({ ...card.versions.at(-1), id: card.id, archived: card.archived })
async function getCard(conn, owner, id, write = false) {
  const row = await one(conn, 'SELECT payload FROM characters WHERE owner=$1 AND id=$2' + (write ? ' FOR UPDATE' : ''), [owner, uuid.parse(id)])
  if (!row) throw new HttpError(404, '找不到这个角色。')
  return unseal(row.payload)
}

async function getImportPersona(conn, account, id) {
  const persona = presetRole(id) ?? latestCard(await getCard(conn, account.id, id))
  if (persona.archived) throw new HttpError(409, '请选择使用中的角色。')
  enforcePersona(account, persona)
  return persona
}

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
}
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const importBody = z.object({
  id: uuid,
  conflict: z.enum(['ask', 'skip', 'copy']).default('ask'),
  card: uuid.optional(),
  entries: z.array(z.object({
    raw: z.unknown(),
    images: z.array(z.object({ path: z.string().max(4096), data: z.string().max(archiveImageBase64Limit) })).max(500),
  })).min(1).max(1000),
})
const statuses = { FINISHED: 'done', WIP: 'stopped', INCOMPLETE: 'stopped', FAILED: 'error',
  CONTEXT_LENGTH_EXCEEDED: 'error', TIMEOUT: 'error', CONTENT_FILTER: 'refused' }

function prepareImport(entry) {
  const { raw } = entry
  let size = Buffer.byteLength(JSON.stringify(raw) || '')
  if (size > limits.session) throw new HttpError(413, '单段对话超过 12 MB。')
  const report = inspectSession(raw)
  const { session } = report
  if (session.title?.length > 2000) throw new HttpError(400, '归档标题过长。')
  const files = new Map()
  for (const image of entry.images) {
    const bytes = Buffer.from(image.data, 'base64')
    const type = imageMime(bytes)
    if (!report.assets.has(image.path) || files.has(image.path) || !type || bytes.length > limits.image) {
      throw new HttpError(400, '归档包含无效的图片或图片路径。')
    }
    size += bytes.length
    files.set(image.path, { id: randomUUID(), bytes, type })
  }
  const fingerprint = digest(canonical(raw) + canonical([...files].map(([path, file]) => [path, digest(file.bytes)]).sort(([a],[b]) => a.localeCompare(b))))
  const chat = freshChat(session.title || '未命名对话')
  const ids = new Map(session.messages.map(message => [message.id, randomUUID()]))
  chat.current = ids.get(session.current_message_id) ?? null
  chat.created = session.inserted_at
  chat.updated = session.updated_at
  chat.imported = true
  chat.raw = raw
  chat.messages = session.messages.map(m => {
    const join = types => m.fragments.filter(f => types.includes(f.type)).map(f => f.content).join('\n\n')
    return { id: ids.get(m.id), sourceId: m.id, parent: ids.get(m.parent_id) ?? null,
      role: m.role === 'USER' ? 'user' : 'assistant', status: statuses[m.status], ...archivedReplyProcess(m),
      created: m.inserted_at, text: m.status === 'CONTENT_FILTER' ? '' : join(['REQUEST', 'RESPONSE']),
      thinking: m.status === 'CONTENT_FILTER' ? '' : join(['THINK']),
      template: join(['TEMPLATE_RESPONSE']), citations: m.fragments.flatMap(f => f.type === 'TOOL_SEARCH'
        ? f.results.map(result => ({ title: result.title, url: result.url }))
        : f.type === 'TOOL_OPEN' && f.url ? [{ url: f.url, title: f.title }]
          : f.type === 'READ_LINK' ? f.results.filter(result => result.url) : []),
      searchSteps: m.fragments.flatMap(f => f.type === 'TOOL_SEARCH' ? f.queries.map(query => '搜索 · ' + query)
        : f.type === 'TOOL_FIND' && f.pattern ? ['页内查找 · ' + f.pattern] : []),
      files: m.fragments.flatMap(f => f.type === 'FILE' ? f.files.map(file => {
        const asset = file.is_image ? files.get(file.export_path) : null
        if (asset) asset.name = file.file_name
        return { id: asset?.id ?? null, name: file.file_name, size: file.file_size, type: asset?.type ?? null, image: file.is_image }
      }) : []),
    }
  })
  return { chat, files, fingerprint, source: session.id, size }
}

export async function insertFile(conn, owner, chat, file) {
  const { id, name, type, bytes, layout, image = type.startsWith('image/') } = file
  const meta = { id, name, type, image, size: bytes.length, layout }
  await conn.query('INSERT INTO files(owner,id,chat,payload,bytes) VALUES($1,$2,$3,$4,$5)',
    [owner, id, chat, seal(meta), lockBytes(bytes)])
  return meta
}

async function enqueueDeletes(conn, owner, chat) {
  await conn.query('INSERT INTO pending_file_deletes(id) SELECT upstream FROM files WHERE owner=$1 AND ($2::uuid IS NULL OR chat=$2) AND upstream IS NOT NULL ON CONFLICT DO NOTHING',
    [owner, chat])
  await conn.query(`
    INSERT INTO pending_file_deletes(id,owner,credential)
    SELECT refs.upstream,f.owner,refs.credential
    FROM files f JOIN file_upstreams refs ON refs.owner=f.owner AND refs.file=f.id
    WHERE f.owner=$1 AND ($2::uuid IS NULL OR f.chat=$2) ON CONFLICT DO NOTHING`, [owner, chat])
}

const chatResponse = chat => {
  const { raw, ...view } = chat
  if (raw && view.messages.some(message => message.sourceId !== undefined && message.role === 'assistant' && !message.process)) {
    let source
    try {
      source = new Map(inspectSession(raw).session.messages.map(message => [message.id, message]))
    } catch { return view }
    view.messages = view.messages.map(message => {
      const original = source.get(message.sourceId)
      return message.role === 'assistant' && !message.process && original
        ? { ...message, ...archivedReplyProcess(original) } : message
    })
  }
  return view
}

export function storageRoutes(app) {
  const readChats = owner => db.query('SELECT payload FROM chats WHERE owner=$1 ORDER BY updated_at DESC,id', [owner])
  app.get('/api/chats', async (req, res) => {
    const { rows } = await db.query(`SELECT c.payload, s.version AS cover_version FROM chats c LEFT JOIN story_covers s
      ON s.owner=c.owner AND s.id=c.id WHERE c.owner=$1 ORDER BY c.updated_at DESC,c.id`, [req.account.id])
    res.json(rows.map(row => {
      const chat = unseal(row.payload)
      const recent = [...ancestors(chat)].reverse().find(message => message.status !== 'refused' && (message.text || message.template))
      const persona = roleAt(chat)
      return { id: chat.id, title: chat.title, updated: chat.updated, imported: chat.imported, pinnedAt: chat.pinnedAt ?? null,
        archived: !!chat.archived, count: chat.messages.filter(node => !node.importPlaceholder).length, persona: persona?.name, cardId: persona?.id,
        preview: (recent?.text || recent?.template || persona?.opening || '').trim().slice(0, 140), coverVersion: row.cover_version }
    }))
  })
  app.post('/api/chats/search', async (req, res) => {
    const query = z.object({ query: text(180).min(1), archived: z.boolean().default(false) }).parse(req.body)
    const needle = query.query.toLocaleLowerCase()
    const { rows } = await readChats(req.account.id)
    res.json(rows.flatMap(row => {
      const chat = unseal(row.payload)
      if (!!chat.archived !== query.archived) return []
      if ([chat.title, roleAt(chat)?.name].some(value => value?.toLocaleLowerCase().includes(needle))) return [chat.id]
      return chat.messages.some(node => node.status !== 'refused' &&
        [node.text, node.template].some(value => value?.toLocaleLowerCase().includes(needle))) ? [chat.id] : []
    }))
  })
  app.get('/api/chats/:id', async (req, res) => res.json(chatResponse(await getChat(db, req.account.id, req.params.id))))
  app.post('/api/chats', async (req, res) => {
    const owner = req.account.id
    const { card: cardId, resume } = z.object({ card: uuid.optional(), resume: z.boolean().default(false) }).parse(req.body ?? {})
    if (!cardId) {
      const chat = freshChat()
      await insertChat(db, owner, chat)
      return res.json(chat)
    }
    const result = await transaction(async conn => {
      if (resume) {
        await one(conn, 'SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [owner])
        const { rows } = await conn.query('SELECT payload FROM chats WHERE owner=$1 ORDER BY updated_at DESC,id', [owner])
        let empty
        for (const row of rows) {
          const story = unseal(row.payload)
          if (story.archived || roleAt(story)?.id !== cardId) continue
          if (story.messages.length) return story
          empty ??= story
        }
        if (empty) return empty
      }
      const chat = freshChat()
      const card = presetRole(cardId) ?? latestCard(await getCard(conn, owner, cardId))
      if (card.archived) throw new HttpError(409, '请先恢复这个角色。')
      enforcePersona(req.account, card)
      chat.bindings.root = card
      chat.title = card.name + '的故事'
      chat.customTitle = true
      await insertChat(conn, owner, chat)
      return chat
    })
    res.json(chatResponse(result))
  })
  app.patch('/api/chats/:id', async (req, res) => {
    const action = z.discriminatedUnion('action', [
      z.object({ action: z.literal('rename'), title: text(120).min(1) }),
      z.object({ action: z.literal('pinChat'), pinned: z.boolean() }),
      z.object({ action: z.literal('archiveChat'), archived: z.boolean() }),
      z.object({ action: z.literal('select'), node: uuid }),
      z.object({ action: z.literal('bind'), card: uuid.nullable(), at: uuid.nullable().optional() }),
      z.object({ action: z.literal('pin'), node: uuid.nullable().default(null), value: text(2000).min(1) }),
      z.object({ action: z.literal('editMemory'), id: uuid, value: text(2000).min(1) }),
      z.object({ action: z.literal('removeMemory'), id: uuid }),
      z.object({ action: z.literal('exclude'), node: uuid }),
      z.object({ action: z.literal('include'), node: uuid }),
      z.object({ action: z.literal('clearSummaries') }),
    ]).parse(req.body)
    const chat = await editChat(req.account.id, req.params.id, async (chat, conn) => {
      if (action.action === 'archiveChat') {
        if (chat.status === 'generating') throw new HttpError(409, '请先停止生成。')
        chat.archived = action.archived
        if (action.archived) chat.pinnedAt = null
        return
      }
      if (action.action === 'pinChat') {
        if (chat.archived) throw new HttpError(409, '请先恢复已归档的对话。')
        chat.pinnedAt = action.pinned ? chat.pinnedAt ?? now() : null
        return
      }
      if (chat.status === 'generating') throw new HttpError(409, '请先停止生成。')
      const path = ancestors(chat)
      const pathIds = new Set(path.map(message => message.id))
      switch (action.action) {
        case 'rename':
          chat.title = action.title
          chat.customTitle = true
          break
        case 'select':
          if (!chat.messages.some(message => message.id === action.node)) throw new HttpError(404, '找不到消息。')
          chat.current = action.node
          break
        case 'bind': {
          if (action.at !== undefined && chat.current !== action.at) throw new HttpError(409, '故事分支已改变，请重新选择要续聊的分支。')
          const card = action.card ? presetRole(action.card) ?? latestCard(await getCard(conn, req.account.id, action.card)) : null
          if (card?.archived) throw new HttpError(409, '请先恢复这个角色。')
          enforcePersona(req.account, card)
          chat.bindings[chat.current ?? 'root'] = card
          break
        }
        case 'pin': {
          if (action.node && (!storyPath(chat, chat.current, roleAt(chat)).some(node => node.id === action.node) || chat.omitted.includes(action.node))) {
            throw new HttpError(400, '消息不在当前故事的记忆范围内。')
          }
          if (chat.memories.length >= 50) throw new HttpError(409, '每段对话最多保留 50 条手动记忆。')
          chat.memories.push({ id: randomUUID(), anchor: action.node ?? chat.current, source: action.node,
            persona: roleAt(chat)?.id ?? null, value: action.value })
          break
        }
        case 'editMemory':
        case 'removeMemory': {
          const memory = chat.memories.find(item => item.id === action.id)
          if (!memory) throw new HttpError(404, '找不到记忆。')
          if (action.action === 'removeMemory') chat.memories = chat.memories.filter(item => item.id !== memory.id)
          else memory.value = action.value
          break
        }
        case 'exclude':
          if (!pathIds.has(action.node)) throw new HttpError(400, '找不到当前分支的这条消息。')
          chat.omitted = [...new Set([...chat.omitted, action.node])]
          chat.memories = chat.memories.filter(item => item.source !== action.node)
          chat.summaries = chat.summaries.filter(item => !item.coverage.includes(action.node))
          break
        case 'include':
          chat.omitted = chat.omitted.filter(id => id !== action.node)
          break
        case 'clearSummaries':
          chat.summaries = []
          chat.summaryRevision = (chat.summaryRevision ?? 0) + 1
          break
      }
    })
    res.json(chatResponse(chat))
  })
  app.delete('/api/chats/:id', async (req, res) => {
    const owner = req.account.id
    await transaction(async conn => {
      await getChat(conn, owner, req.params.id, true)
      await enqueueDeletes(conn, owner, req.params.id)
      await conn.query('DELETE FROM chats WHERE owner=$1 AND id=$2', [owner, req.params.id])
    })
    res.json({ ok: true })
  })
  app.get('/api/chats/:id/cover', coverResponse('story'))
  app.put('/api/chats/:id/cover', async (req, res) => {
    const { cover } = coverChange.required().parse(req.body)
    const bytes = decodeCover(cover)
    const coverVersion = await transaction(async conn => {
      const chat = await getChat(conn, req.account.id, req.params.id, true)
      if (!roleAt(chat)) throw new HttpError(409, '角色故事可以设置故事封面。')
      return saveCover(conn, 'story', req.account.id, chat.id, bytes)
    })
    res.json({ coverVersion })
  })
  app.get('/api/characters', async (req, res) => {
    const { rows } = await db.query(`SELECT c.payload, s.version AS cover_version FROM characters c LEFT JOIN character_covers s
      ON s.owner=c.owner AND s.id=c.id WHERE c.owner=$1`, [req.account.id])
    res.json(rows.map(row => ({ ...latestCard(unseal(row.payload)), coverVersion: row.cover_version })).sort((a,b) => b.created.localeCompare(a.created)))
  })
  app.get('/api/characters/:id/cover', coverResponse('role'))
  app.post('/api/characters', async (req, res) => {
    const fields = cardFields.parse(req.body)
    const bytes = decodeCover(coverChange.parse(req.body).cover)
    enforcePersona(req.account, fields)
    const owner = req.account.id
    const card = { id: randomUUID(), archived: false, versions: [{ ...fields, version: 1, created: now() }] }
    const coverVersion = await transaction(async conn => {
      await conn.query('INSERT INTO characters VALUES($1,$2,$3)', [owner, card.id, seal(card)])
      return saveCover(conn, 'role', owner, card.id, bytes)
    })
    res.json({ ...latestCard(card), coverVersion })
  })
  app.patch('/api/characters/:id', async (req, res) => {
    const owner = req.account.id
    const bytes = decodeCover(coverChange.parse(req.body).cover)
    const result = await transaction(async conn => {
      const card = await getCard(conn, owner, req.params.id, true)
      if (!Object.hasOwn(req.body, 'description') && typeof req.body.archived === 'boolean') card.archived = req.body.archived
      else {
        const fields = cardFields.parse(req.body)
        enforcePersona(req.account, fields)
        card.versions.push({ ...fields, version: card.versions.at(-1).version + 1, created: now() })
      }
      await conn.query('UPDATE characters SET payload=$3 WHERE owner=$1 AND id=$2', [owner, card.id, seal(card)])
      const coverVersion = await saveCover(conn, 'role', owner, card.id, bytes)
      return { ...latestCard(card), coverVersion }
    })
    res.json(result)
  })
  app.get('/api/role-favorites', async (req, res) => {
    const { rows } = await db.query('SELECT card FROM role_favorites WHERE owner=$1 ORDER BY card', [req.account.id])
    res.json(rows.map(row => row.card))
  })
  app.put('/api/role-favorites/:id', async (req, res) => {
    const id = uuid.parse(req.params.id)
    const { favorite } = z.object({ favorite: z.boolean() }).parse(req.body)
    const owner = req.account.id
    if (favorite) {
      const card = presetRole(id) ?? latestCard(await getCard(db, owner, id))
      if (card.archived) throw new HttpError(409, '请先恢复这个角色。')
      enforcePersona(req.account, card)
      await db.query('INSERT INTO role_favorites VALUES($1,$2) ON CONFLICT DO NOTHING', [owner, id])
    } else {
      await db.query('DELETE FROM role_favorites WHERE owner=$1 AND card=$2', [owner, id])
    }
    res.json({ favorite })
  })
  app.post('/api/imports/transcript', async (req, res) => {
    const { id, card, title, source, json } = z.object({ id: uuid, card: uuid.optional(),
      title: text(120).default(''), source: z.string().max(transcriptLimit), json: z.boolean().default(false) }).parse(req.body)
    if (Buffer.byteLength(source) > transcriptLimit) throw new HttpError(413, '文本或 JSON 最大 2 MB。')
    let parsed
    try { parsed = readTranscript(source, json) }
    catch (error) { throw new HttpError(400, error.message) }
    if (!parsed.entries?.length) throw new HttpError(400, '请从数据管理恢复本站备份。')
    const owner = req.account.id
    const result = await transaction(async conn => {
      await one(conn, 'SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [owner])
      const previous = await one(conn, 'SELECT payload FROM imports WHERE owner=$1 AND id=$2', [owner, id])
      if (previous) return unseal(previous.payload)
      const persona = card ? await getImportPersona(conn, req.account, card) : null
      const added = []
      for (const entry of parsed.entries) {
        if (!entry.messages.length || entry.messages.length > 5000) throw new HttpError(400, '每段可导入 1 至 5000 条消息。')
        const chat = freshChat(entry.title || title || (persona ? persona.name + '的导入故事' : '导入的 AI 对话'))
        chat.customTitle = true
        chat.imported = true
        if (persona) chat.bindings.root = persona
        let sourceId = 0
        const append = (role, value, template = '', importPlaceholder = false) => {
          const previousNode = chat.messages.at(-1)
          if (previousNode?.role === role || !previousNode && role === 'assistant') {
            append(role === 'assistant' ? 'user' : 'assistant', '', '', true)
          }
          chat.messages.push({ id: randomUUID(), parent: chat.messages.at(-1)?.id ?? null, role,
            sourceId: sourceId++, status: 'done', text: value, ...(template && { template }),
            ...(importPlaceholder && { importPlaceholder: true }), created: chat.created })
        }
        for (const message of entry.messages) {
          if (message.role) append(message.role, message.text)
          else append('user', '', message.text)
        }
        chat.current = chat.messages.at(-1)?.id ?? null
        await insertChat(conn, owner, chat)
        added.push({ id: chat.id, title: chat.title })
      }
      const outcome = { added, skipped: [], conflicts: [] }
      await conn.query('INSERT INTO imports VALUES($1,$2,$3)', [owner, id, seal(outcome)])
      return outcome
    })
    res.json(result)
  })
  app.post('/api/imports', async (req, res) => {
    const owner = req.account.id
    const params = importBody.parse(req.body)
    let total = 0
    const entries = params.entries.map(entry => {
      try {
        const imported = prepareImport(entry)
        total += imported.size
        if (total > limits.selection) throw new HttpError(413, '所选会话超过 50 MB，请分批导入。')
        return imported
      } catch (error) { throw new HttpError(error.status || 400, error.message) }
    })
    if (new Set(entries.map(entry => entry.source)).size !== entries.length) throw new HttpError(400, '导入选择包含重复的源会话。')
    const outcome = await transaction(async conn => {
      await one(conn, 'SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [owner])
      const previous = await one(conn, 'SELECT payload FROM imports WHERE owner=$1 AND id=$2', [owner, params.id])
      if (previous) return unseal(previous.payload)
      const persona = params.card ? await getImportPersona(conn, req.account, params.card) : null
      const resolved = []
      const conflicts = []
      for (const entry of entries) {
        const { rows } = await conn.query('SELECT id,fingerprint FROM chats WHERE owner=$1 AND source_id=$2', [owner, entry.source])
        const same = rows.find(row => row.fingerprint === entry.fingerprint)
        if (!same && rows.length) conflicts.push({ title: entry.chat.title, source: entry.source })
        resolved.push({ ...entry, same, collision: rows.length > 0 })
      }
      if (params.conflict === 'ask' && conflicts.length) return { conflicts }
      const result = { added: [], skipped: [], conflicts }
      for (const entry of resolved) {
        if (entry.same || (entry.collision && params.conflict === 'skip')) {
          result.skipped.push({ id: entry.same?.id, title: entry.chat.title })
          continue
        }
        if (persona) entry.chat.bindings.root = persona
        await insertChat(conn, owner, entry.chat, entry.source, entry.fingerprint)
        for (const file of entry.files.values()) await insertFile(conn, owner, entry.chat.id, file)
        result.added.push({ id: entry.chat.id, title: entry.chat.title })
      }
      await conn.query('INSERT INTO imports VALUES($1,$2,$3)', [owner, params.id, seal(result)])
      return result
    })
    res.json(outcome)
  })
  app.get('/api/files/:id', async (req, res) => {
    const file = await one(db, 'SELECT payload,bytes FROM files WHERE owner=$1 AND id=$2', [req.account.id, uuid.parse(req.params.id)])
    if (!file) throw new HttpError(404, '找不到附件。')
    const meta = unseal(file.payload)
    res.set('Content-Type', meta.type).set('X-Content-Type-Options', 'nosniff')
    if (!meta.image) res.attachment(meta.name)
    res.send(unlockBytes(file.bytes))
  })
  app.get('/api/export', async (req, res) => {
    const owner = req.account.id
    const chat = req.query.chat ? uuid.parse(req.query.chat) : null
    const backup = await transaction(async conn => {
      const { rows: chats } = await conn.query('SELECT payload FROM chats WHERE owner=$1 AND ($2::uuid IS NULL OR id=$2)', [owner, chat])
      if (chat && !chats.length) throw new HttpError(404, '找不到这段对话。')
      const { rows: cards } = await conn.query('SELECT payload FROM characters WHERE owner=$1 AND $2::uuid IS NULL', [owner, chat])
      const { rows: files } = await conn.query('SELECT payload,bytes,chat FROM files WHERE owner=$1 AND ($2::uuid IS NULL OR chat=$2)', [owner, chat])
      const conversations = chats.map(row => unseal(row.payload))
      const cardIds = new Set()
      if (chat) for (const role of [...Object.values(conversations[0].bindings), ...conversations[0].messages.map(node => node.persona)]) {
        if (role) cardIds.add(role.id)
      }
      return { format: 'deeprechat-backup', version: 1, label: 'assistant 消息为人工智能生成', exported: now(),
        conversations, characters: cards.map(row => unseal(row.payload)),
        attachments: files.map(row => ({ ...unseal(row.payload), conversation: row.chat, data: unlockBytes(row.bytes).toString('base64') })),
        covers: await exportCovers(conn, owner, chat, [...cardIds]) }
    })
    res.attachment('deeprechat-' + now().slice(0, 10) + '.json').json(backup)
  })
  app.delete('/api/data', async (req, res) => {
    if (req.body?.confirmation !== '删除') throw new HttpError(400, '请填写「删除」确认操作。')
    const owner = req.account.id
    await transaction(async conn => {
      await one(conn, 'SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [owner])
      await enqueueDeletes(conn, owner, null)
      for (const table of ['chats', 'characters', 'imports', 'feedback', 'role_favorites']) await conn.query('DELETE FROM ' + table + ' WHERE owner=$1', [owner])
    })
    res.json({ ok: true })
  })
  app.post('/api/feedback', async (req, res) => {
    const feedback = z.object({ category: z.enum(['bug', 'safety', 'appeal', 'other']), message: text(2000).min(5) }).parse(req.body)
    const id = randomUUID()
    await db.query('INSERT INTO feedback(id,owner,category,payload) VALUES($1,$2,$3,$4)', [id, req.account.id, feedback.category, seal(feedback.message)])
    res.json({ id })
  })
}

export { chatResponse }
