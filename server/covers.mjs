import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { db, lockBytes, one, unlockBytes } from './db.mjs'
import { HttpError, uuid } from './util.mjs'
import { coverBase64Limit, coverLimit, coverMaxEdge } from '../shared/cover-image.mjs'

const tables = { role: 'character_covers', story: 'story_covers' }
export const coverData = z.string().max(coverBase64Limit)
export const coverChange = z.object({ cover: coverData.nullable().optional() })

function dimensions(bytes) {
  if (bytes[0] !== 255 || bytes[1] !== 216 || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) return
  for (let offset = 2; offset < bytes.length - 4;) {
    if (bytes[offset++] !== 255) return
    while (bytes[offset] === 255) offset++
    const tag = bytes[offset++]
    if ([0, 1, 216, 217, 218].includes(tag) || offset + 2 > bytes.length) return
    const length = bytes.readUInt16BE(offset)
    if (length < 2 || offset + length > bytes.length - 2) return
    if (tag === 192 || tag === 193 || tag === 194) {
      if (length < 8) return
      return [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)]
    }
    offset += length
  }
}

export function decodeCover(value) {
  if (value == null) return value
  const bytes = Buffer.from(value, 'base64')
  if (bytes.length > coverLimit) throw new HttpError(413, '封面图片太大，请换一张再试。')
  const size = dimensions(bytes)
  if (bytes.toString('base64') !== value || !size || size.some(edge => edge < 1 || edge > coverMaxEdge)) {
    throw new HttpError(400, '封面图片无法读取，请重新选择。')
  }
  return bytes
}

export async function saveCover(conn, kind, owner, id, bytes) {
  const table = tables[kind]
  if (bytes === undefined) return (await one(conn, `SELECT version FROM ${table} WHERE owner=$1 AND id=$2`, [owner, id]))?.version ?? null
  if (bytes === null) {
    await conn.query(`DELETE FROM ${table} WHERE owner=$1 AND id=$2`, [owner, id])
    return null
  }
  const version = randomUUID()
  await conn.query(`INSERT INTO ${table} VALUES($1,$2,$3,$4) ON CONFLICT(owner,id) DO UPDATE SET version=$3,bytes=$4`,
    [owner, id, version, lockBytes(bytes)])
  return version
}

export function coverResponse(kind) {
  return async (req, res) => {
    const item = await one(db, `SELECT bytes FROM ${tables[kind]} WHERE owner=$1 AND id=$2`, [req.account.id, uuid.parse(req.params.id)])
    if (!item) throw new HttpError(404, '找不到这张封面。')
    res.type('jpeg').send(unlockBytes(item.bytes))
  }
}

export async function exportCovers(conn, owner, chat, cardIds) {
  const { rows: stories } = await conn.query('SELECT id,bytes FROM story_covers WHERE owner=$1 AND ($2::uuid IS NULL OR id=$2)', [owner, chat])
  const { rows: roles } = await conn.query('SELECT id,bytes FROM character_covers WHERE owner=$1 AND ($2::uuid IS NULL OR id=ANY($3::uuid[]))',
    [owner, chat, cardIds])
  return Object.entries({ role: roles, story: stories }).flatMap(([kind, rows]) => rows.map(({ id, bytes }) => ({
    kind, id, data: unlockBytes(bytes).toString('base64'),
  })))
}
