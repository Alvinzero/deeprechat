import { randomUUID, createHash } from 'node:crypto'
import { z } from 'zod'
import { db, one, seal, unseal, transaction } from './db.mjs'
import { cardFields, enforcePersona, insertChat, insertFile } from './storage.mjs'
import { HttpError, now, uuid } from './util.mjs'
import { MB, archiveImageBase64Limit, imageMime, limits } from '../shared/archive.mjs'
import { verifyAttachment } from './attachments.mjs'
import { attachmentLimits } from '../shared/attachment-formats.mjs'
import { presetRole } from '../shared/preset-roles.mjs'
import { sourceIcon, webLink } from '../shared/reply-process.mjs'
import { coverData, decodeCover, saveCover } from './covers.mjs'

const date = z.iso.datetime({ offset: true })
const roleVersion = cardFields.extend({ version: z.number().int().min(1), created: date })
const persona = roleVersion.extend({ id: uuid, archived: z.boolean().default(false) }).nullable()
const fileRef = z.object({ id: uuid.nullable(), name: z.string().max(4096),
  size: z.number().min(0), type: z.string().max(200).nullable(), image: z.boolean(), layout: z.boolean().optional() })
const bounded = z.string().max(12 * MB)
const replyProcess = z.array(z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('thinking'), text: bounded }),
  z.object({
    kind: z.enum(['search', 'read']), id: z.string().min(1).max(160), state: z.enum(['pending', 'done', 'failed']),
    action: z.enum(['search', 'open_page', 'find_in_page', 'read_link']).optional(),
    queries: z.array(z.string().max(200)).max(12).optional(),
    pattern: z.string().max(200).optional(),
    target: z.string().max(2000).refine(url => !!webLink(url)).optional(),
    links: z.array(z.object({ url: z.string().max(2000), title: z.string().max(500), site: z.string().max(120).optional(),
      snippet: z.string().max(600).optional(), icon: z.string().max(2000).refine(url => !!sourceIcon(url)).optional() })
      .refine(link => !!webLink(link.url, link.title))).max(1000),
  }),
])).max(1000)
const message = z.object({
  id: uuid, parent: uuid.nullable(), sourceId: z.number().int().optional(), importPlaceholder: z.boolean().optional(), persona: persona.optional(),
  role: z.enum(['user', 'assistant']), status: z.enum(['done', 'stopped', 'refused', 'error', 'length', 'generating']),
  created: date, text: bounded, thinking: bounded.optional(), template: bounded.optional(),
  error: z.string().max(500).optional(), files: z.array(fileRef).max(1000).optional(),
  citations: z.array(z.object({ title: z.string().nullable().optional(), url: z.string().max(2000), offset: z.number().int().positive().optional() })).max(500).optional(),
  searchSteps: z.array(z.string().max(2000)).max(500).optional(),
  process: replyProcess.optional(), thinkingMs: z.number().int().nonnegative().optional(),
  options: z.object({ thinking: z.boolean(), search: z.boolean(), urls: z.boolean() }).optional(),
  excerpts: z.array(uuid).max(20).optional(), trimmed: z.boolean().optional(),
})
const conversation = z.object({
  id: uuid, title: z.string().max(2000), created: date, updated: date, current: uuid.nullable(),
  messages: z.array(message).max(30000), bindings: z.record(z.union([z.literal('root'), uuid]), persona),
  memories: z.array(z.object({ id: uuid, anchor: uuid.nullable(), source: uuid.nullable(), persona: uuid.nullable(),
    value: z.string().max(2000) })).max(50),
  omitted: z.array(uuid).max(30000),
  summaries: z.array(z.object({ id: uuid, coverage: z.array(uuid).max(30000), from: date, to: date,
    text: bounded, created: date })).max(1000),
  imported: z.boolean(), archived: z.boolean().optional(), customTitle: z.boolean().optional(), pinnedAt: date.nullable().optional(), raw: z.unknown().optional(),
})
const backup = z.object({
  format: z.enum(['xuyu-backup', 'deeprechat-backup']),
  version: z.literal(1),
  conversations: z.array(conversation).max(1000),
  characters: z.array(z.object({ id: uuid, archived: z.boolean(), versions: z.array(roleVersion).min(1).max(1000) })).max(1000),
  attachments: z.array(fileRef.extend({ id: uuid, conversation: uuid, data: z.string().max(archiveImageBase64Limit) })).max(2000),
  covers: z.array(z.object({ kind: z.enum(['role', 'story']), id: uuid, data: coverData })).max(2000).default([]),
})

function validateTrees(chats) {
  for (const chat of chats) {
    const nodes = new Map()
    for (const node of chat.messages) {
      const parent = nodes.get(node.parent)
      if (nodes.has(node.id) || node.parent !== null && (!parent || parent.role === node.role) || node.parent === null && node.role !== 'user') {
        throw new HttpError(400, '备份包含无效的消息树。')
      }
      nodes.set(node.id, node)
    }
    if (chat.current !== null && !nodes.has(chat.current)) throw new HttpError(400, '备份的当前消息分支无效。')
    const refs = [...chat.omitted, ...chat.summaries.flatMap(item => item.coverage),
      ...chat.memories.flatMap(item => [item.anchor, item.source]).filter(Boolean),
      ...Object.keys(chat.bindings).filter(key => key !== 'root')]
    if (refs.some(id => !nodes.has(id))) throw new HttpError(400, '备份的记忆或角色绑定引用无效。')
  }
}

function attachmentBytes(file) {
  const bytes = Buffer.from(file.data, 'base64')
  const max = file.image ? limits.image : attachmentLimits.file
  if (!bytes.length || bytes.length > max) throw new HttpError(400, '备份包含大小不受支持的附件。')
  if (file.image) {
    const type = imageMime(bytes)
    if (!type) throw new HttpError(400, '备份含不可识别的图片。')
    return { bytes, type }
  }
  const spec = verifyAttachment(file.name, bytes)
  if (spec && !spec.image) return { bytes, type: spec.type }
  const legacy = ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']
  if (legacy.includes(file.type) && bytes.length <= 5 * MB) return { bytes, type: file.type }
  throw new HttpError(400, '备份含不可识别的附件格式。')
}

export function backupRoutes(app) {
  app.post('/api/restore', async (req, res) => {
    const { payload } = z.object({ payload: z.string().max(29 * MB) }).parse(req.body)
    let parsed
    try { parsed = backup.parse(JSON.parse(payload)) } catch { throw new HttpError(400, '请选择本工作台导出的第 1 版 JSON 备份。') }
    const { conversations, characters, attachments, covers } = parsed
    validateTrees(conversations)
    const chatIds = new Map(conversations.map(item => [item.id, randomUUID()]))
    const cardIds = new Map(characters.map(item => [item.id, randomUUID()]))
    if (chatIds.size !== conversations.length || cardIds.size !== characters.length) throw new HttpError(400, '备份含重复记录。')
    const cardBySource = new Map(characters.map(item => [item.id, item]))
    function remapPersona(snapshot) {
      if (!snapshot) return null
      enforcePersona(req.account, snapshot)
      const preset = presetRole(snapshot.id)
      if (preset && !cardBySource.has(snapshot.id)) {
        cardIds.set(snapshot.id, snapshot.id)
        return preset
      }
      if (!cardIds.has(snapshot.id)) cardIds.set(snapshot.id, randomUUID())
      const source = cardBySource.get(snapshot.id)
      const { id, archived, ...version } = snapshot
      if (!source) cardBySource.set(id, { id, archived, versions: [version] })
      else if (!source.versions.some(item => item.version === version.version)) source.versions.push(version)
      return { ...snapshot, id: cardIds.get(id) }
    }
    const assets = new Map()
    for (const file of attachments) {
      const target = chatIds.get(file.conversation)
      if (!target || assets.has(file.id)) throw new HttpError(400, '附件归属无效或重复。')
      const contents = attachmentBytes(file)
      assets.set(file.id, { ...file, ...contents, id: randomUUID(), chat: target })
    }
    for (const chat of conversations) {
      const id = chatIds.get(chat.id)
      chat.id = id
      chat.status = null
      chat.operation = null
      for (const [anchor, snapshot] of Object.entries(chat.bindings)) chat.bindings[anchor] = remapPersona(snapshot)
      for (const node of chat.messages) {
        if (Object.hasOwn(node, 'persona')) node.persona = remapPersona(node.persona)
        if (node.status === 'generating') node.status = 'stopped'
        if (node.status === 'refused') Object.assign(node, { text: '', thinking: '', citations: [], searchSteps: [], process: [], thinkingMs: undefined })
        node.files = node.files?.map(file => {
          if (!file.id) return file
          const asset = assets.get(file.id)
          if (!asset || asset.chat !== id) throw new HttpError(400, '备份缺少对应附件。')
          return { ...file, id: asset.id, type: asset.type }
        })
      }
      for (const item of chat.memories) item.persona = cardIds.get(item.persona) ?? null
    }
    const coverKeys = new Set()
    const coverImages = covers.map(({ kind, id, data }) => {
      const key = kind + ':' + id
      const target = kind === 'story' ? chatIds.get(id) : cardBySource.has(id) && cardIds.get(id)
      if (!target || coverKeys.has(key)) throw new HttpError(400, '备份的封面归属无效或重复。')
      coverKeys.add(key)
      return { kind, id: target, bytes: decodeCover(data) }
    })
    const owner = req.account.id
    const digest = createHash('sha256').update(payload).digest()
    digest[6] = (digest[6] & 0x0f) | 0x40
    digest[8] = (digest[8] & 0x3f) | 0x80
    const hash = digest.subarray(0, 16).toString('hex')
    const importId = [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20)].join('-')
    const result = await transaction(async conn => {
      await one(conn, 'SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [owner])
      const old = await one(conn, 'SELECT payload FROM imports WHERE owner=$1 AND id=$2', [owner, importId])
      if (old) return { ...unseal(old.payload), repeated: true }
      for (const source of cardBySource.values()) {
        for (const snapshot of source.versions) enforcePersona(req.account, snapshot)
        const id = cardIds.get(source.id)
        await conn.query('INSERT INTO characters VALUES($1,$2,$3)', [owner, id, seal({
          ...source, id, versions: source.versions.sort((a, b) => a.version - b.version),
        })])
      }
      for (const chat of conversations) await insertChat(conn, owner, chat)
      for (const file of assets.values()) await insertFile(conn, owner, file.chat, file)
      for (const image of coverImages) await saveCover(conn, image.kind, owner, image.id, image.bytes)
      const summary = { conversations: conversations.length, characters: cardBySource.size, attachments: assets.size, time: now() }
      await conn.query('INSERT INTO imports VALUES($1,$2,$3)', [owner, importId, seal(summary)])
      return summary
    })
    res.json(result)
  })
}
