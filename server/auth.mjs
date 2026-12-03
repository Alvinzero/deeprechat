import { randomBytes, randomUUID, createHash, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { z } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { db, one, transaction } from './db.mjs'
import { claimDeviceCredit } from './wallet.mjs'
import { HttpError } from './util.mjs'

const derive = promisify(scrypt)
const lifespan = 30 * 24 * 60 * 60 * 1000
const digest = token => createHash('sha256').update(token).digest('hex')
const secure = process.env.COOKIE_SECURE === '1'
const name = secure ? '__Host-xuyu' : 'xuyu'
const flags = { httpOnly: true, sameSite: 'strict', secure, path: '/' }

const authLimit = rateLimit({ windowMs: 60_000, limit: 25, message: { error: '尝试次数较多，请稍后再试。' } })
const identifier = z.string().trim().toLowerCase().max(254).refine(value =>
  z.email().safeParse(value).success || /^[a-z0-9_]{3,32}$/.test(value))
const credentials = z.object({ identifier: identifier.optional(), email: z.email().optional(),
  password: z.string().min(8).max(128) }).transform(({ identifier: name,email,password }) =>
  ({ name: name ?? identifier.parse(email),password }))

const credentialToken = req => req.headers.cookie?.split(';').map(pair => pair.trim()).find(pair => pair.startsWith(name + '='))?.slice(name.length + 1)
async function session(req, res, owner, registered = false) {
  const token = randomBytes(32).toString('hex')
  await transaction(async conn => {
    if (registered) await claimDeviceCredit(conn,req,owner)
    if (req.sessionHash) await conn.query('DELETE FROM sessions WHERE hash = $1', [req.sessionHash])
    await conn.query('INSERT INTO sessions(hash,owner,expires,operator_login) VALUES($1,$2,$3,$4)', [digest(token), owner, new Date(Date.now() + lifespan), registered && owner === process.env.ADMIN_ACCOUNT_ID])
  })
  res.cookie(name, token, { ...flags, maxAge: lifespan })
}

export async function identity(req, _res, next) {
  const token = credentialToken(req)
  if (token && /^[0-9a-f]{64}$/.test(token)) {
    req.sessionHash = digest(token)
    req.account = await one(db, 'SELECT a.id,a.email,a.username,a.adult_verified_at,s.operator_login FROM sessions s JOIN accounts a ON a.id=s.owner WHERE s.hash=$1 AND expires>now()', [req.sessionHash])
  }
  next()
}

export function requireAccount(req, _res, next) {
  if (!req.account) throw new HttpError(401, '请先登录或创建试用会话。')
  next()
}

export function authRoutes(app) {
  app.post('/api/auth/guest', authLimit, async (req, res) => {
    if (req.account) return res.json(req.account)
    if (process.env.ALLOW_GUEST === '0') throw new HttpError(403, '此工作台只对已注册账号开放。')
    const id = randomUUID()
    await db.query('INSERT INTO accounts(id) VALUES($1)', [id])
    await session(req, res, id)
    res.json({ id, email: null })
  })

  app.post('/api/auth/register', authLimit, async (req, res) => {
    if (req.account?.email || req.account?.username) throw new HttpError(409, '请先退出当前账号。')
    const { name, password } = credentials.parse(req.body)
    const email = name.includes('@') ? name : null
    const username = email ? null : name
    const salt = randomBytes(16).toString('hex')
    const hash = (await derive(password, salt, 64)).toString('hex')
    const id = req.account?.id ?? randomUUID()
    try {
      if (req.account) {
        const updated = await one(db, 'UPDATE accounts SET email=$1,password=$2,username=$4 WHERE id=$3 AND email IS NULL AND username IS NULL RETURNING id', [email, salt + ':' + hash, id,username])
        if (!updated) throw new HttpError(409, '此账号已登记。')
      } else await db.query('INSERT INTO accounts(id,email,password,username) VALUES($1,$2,$3,$4)', [id, email, salt + ':' + hash,username])
    } catch (error) {
      if (error.code === '23505') throw new HttpError(409, '这个账号已注册，请登录。')
      throw error
    }
    await session(req, res, id,true)
    res.json({ id, email, username })
  })

  app.post('/api/auth/login', authLimit, async (req, res) => {
    const { name, password } = credentials.parse(req.body)
    const account = await one(db, 'SELECT id,email,username,password FROM accounts WHERE email=$1 OR lower(username)=$1', [name])
    const [salt, hash] = (account?.password || '0000000000000000:' + '0'.repeat(128)).split(':')
    const check = await derive(password, salt, 64)
    if (!timingSafeEqual(check, Buffer.from(hash, 'hex')) || !account) throw new HttpError(401, '账号或密码有误。')
    await session(req, res, account.id,true)
    res.json({ id: account.id, email:account.email,username:account.username })
  })

  app.post('/api/auth/logout', async (req, res) => {
    if (req.sessionHash) await db.query('DELETE FROM sessions WHERE hash=$1', [req.sessionHash])
    res.clearCookie(name, flags).json({ ok: true })
  })
}
