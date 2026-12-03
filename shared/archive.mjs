import { readArchive, readEntry, skipEntry } from './archive/zipReader.ts'
import { checkManifest, readSessionFile, readSessionIndex } from './archive/schema.ts'
import { parseSessionPath } from './archive/paths.ts'

export const MB = 1024 * 1024
export const limits = { zip: 50 * MB, expanded: 100 * MB, session: 12 * MB, image: 8 * MB, entries: 5000, selection: 50 * MB, request: 72 * MB }
export const archiveImageBase64Limit = Math.ceil(limits.image / 3) * 4
const preserved = new Set(['REQUEST', 'RESPONSE', 'THINK', 'TEMPLATE_RESPONSE', 'FILE', 'TOOL_SEARCH', 'TOOL_OPEN', 'TOOL_FIND', 'READ_LINK'])

export function imageMime(bytes) {
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value)) return 'image/png'
  const header = new TextDecoder().decode(bytes.slice(0, 12))
  if (/^GIF8[79]a/.test(header)) return 'image/gif'
  if (header.startsWith('RIFF') && header.endsWith('WEBP')) return 'image/webp'
  return null
}

export function inspectSession(raw) {
  const session = readSessionFile(raw)
  const nodes = new Map()
  const assets = new Map()
  let unknown = 0
  // 编辑第一条提问会创建另一个根。按官方 Demo 的顺序还原所有分支。
  session.messages.sort((a, b) => a.id - b.id)
  for (const message of session.messages) {
    const parent = nodes.get(message.parent_id)
    if (nodes.has(message.id) || (message.parent_id === null
      ? message.role !== 'USER'
      : !parent || parent.role === message.role || message.parent_id >= message.id)) {
      throw new Error('消息分支的父子关系无效。')
    }
    nodes.set(message.id, message)
    for (const fragment of message.fragments) {
      if (fragment.type !== 'FILE') continue
      for (const file of fragment.files) {
        if (file.is_image && file.export_path?.startsWith('chat_sessions/' + session.id + '_files/')) {
          assets.set(file.export_path, file.id)
        }
      }
    }
  }
  for (const message of raw.messages) {
    unknown += message.fragments.filter(fragment => !preserved.has(fragment?.type)).length
  }
  if (session.messages.length && !nodes.has(session.current_message_id)) throw new Error('找不到当前对话分支。')
  const parents = new Set(session.messages.map(message => message.parent_id))
  const branches = session.messages.filter(message => !parents.has(message.id)).length
  return { session, assets, branches, unknown }
}

export async function parseArchive(file, progress = () => {}) {
  if (file.size > limits.zip) throw new Error('ZIP 文件超过 50 MB。')
  const sessions = new Map()
  const pictures = new Map()
  const names = new Set()
  let version
  let index
  let bytes = 0
  for await (const entry of readArchive(file)) {
    bytes += entry.size
    if (bytes > limits.expanded || names.size >= limits.entries) throw new Error('归档展开后超过 100 MB 或 5,000 个条目。')
    if (names.has(entry.path)) throw new Error('归档内存在重复条目。')
    names.add(entry.path)
    const json = async () => {
      if (entry.size > limits.session) throw new Error('单条会话或索引超过 12 MB。')
      return JSON.parse(await (await readEntry(entry)).text())
    }
    if (names.size === 1) {
      if (entry.path !== 'manifest.json') throw new Error('请从 DeepSeek 设置中的数据管理导出完整 ZIP。')
      const manifest = await json()
      version = manifest?.export_format_version
      if (version !== 3) throw new Error('归档版本为 ' + (version ?? '未知') + '，请重新导出 v3 ZIP。')
      checkManifest(manifest)
    } else if (entry.path === 'chat_session_index.json') {
      index = readSessionIndex(await json())
    } else if (parseSessionPath(entry.path)) {
      const raw = await json()
      const report = inspectSession(raw)
      if (report.session.id !== parseSessionPath(entry.path)) throw new Error('会话 ID 与文件名不一致。')
      sessions.set(report.session.id, { raw, ...report })
    } else if (/^chat_sessions\/[^/]+_files\/[^/]+$/.test(entry.path) && entry.size <= limits.image) {
      const blob = await readEntry(entry)
      const mime = imageMime(new Uint8Array(await blob.slice(0, 12).arrayBuffer()))
      if (mime) pictures.set(entry.path, { blob, mime })
    } else {
      await skipEntry(entry)
    }
    progress({ entries: names.size, sessions: sessions.size })
  }
  if (version !== 3 || !index || new Set(index.map(row => row.id)).size !== index.length ||
      index.length !== sessions.size || index.some(row => !sessions.has(row.id))) {
    throw new Error('归档索引和会话文件不一致。')
  }
  return index.map(row => {
    const { raw, session, assets, branches, unknown } = sessions.get(row.id)
    const images = [...assets].flatMap(([path]) => pictures.has(path) ? [{ path, ...pictures.get(path) }] : [])
    const available = new Set(images.map(image => image.path))
    const missing = session.messages.flatMap(message => message.fragments)
      .flatMap(fragment => fragment.type === 'FILE' ? fragment.files : [])
      .filter(file => !file.is_image || !available.has(file.export_path)).length
    return { id: row.id, title: session.title || '未命名对话', updated: session.updated_at,
      count: session.messages.length, branches, unknown, missing, raw, images }
  })
}
