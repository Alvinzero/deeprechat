import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { db, one, signDevice, transaction } from './db.mjs'
import { HttpError, shaDay, uuid } from './util.mjs'

export const deviceGift = 10_000_000
const secure = process.env.COOKIE_SECURE === '1'
const cookieName = secure ? '__Host-deeprechat-device' : 'deeprechat-device'
const hash = (value) => createHash('sha256').update(value).digest('hex')
const deviceCookie = (req) =>
  req.headers.cookie
    ?.split(';')
    .map((pair) => pair.trim())
    .find((pair) => pair.startsWith(cookieName + '='))
    ?.slice(cookieName.length + 1)

function deviceId(req) {
  const cookie = deviceCookie(req) || ''
  if (!/^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(cookie)) return null
  const [id, signature] = cookie.split('.')
  return timingSafeEqual(Buffer.from(signDevice(id), 'hex'), Buffer.from(signature, 'hex')) ? id : null
}

export function identifyBrowser(req, res) {
  if (deviceId(req)) return
  const id = randomBytes(32).toString('hex')
  res.cookie(cookieName, id + '.' + signDevice(id), {
    httpOnly: true,
    secure,
    sameSite: 'strict',
    path: '/',
    maxAge: 400 * 86400000,
  })
}

export const canManageUsers = (account) =>
  account?.operator_login === true && account.id === process.env.ADMIN_ACCOUNT_ID

export async function claimDeviceCredit(conn, req, owner) {
  const device = deviceId(req)
  if (!device) return false
  await conn.query(
    `INSERT INTO wallet_credits(id,owner,kind,tokens,reference)
      VALUES($1,$2,'device',$3,$4) ON CONFLICT DO NOTHING`,
    [randomUUID(), owner, deviceGift, hash(device)],
  )
  return true
}

export async function walletBalance(conn, owner) {
  const row = await one(
    conn,
    `SELECT
    (SELECT COALESCE(sum(tokens),0) FROM wallet_credits WHERE owner=$1) AS credited,
    COALESCE(sum(token_debit),0) AS spent, COALESCE(sum(token_hold),0) AS held
    FROM generation WHERE owner=$1`,
    [owner],
  )
  const credited = Number(row.credited),
    spent = Number(row.spent),
    held = Number(row.held)
  return { credited, spent, held, remaining: credited - spent - held }
}

export async function settleUsage(conn, owner, id, status, usage) {
  await conn.query(
    `UPDATE generation SET status=$3, reserved=0,cost=$4,input=$5::integer,cached=$6::integer,output=$7::integer,
    token_debit=least(token_hold,$5::integer::bigint+$6::integer+$7::integer),token_hold=0
    WHERE owner=$1 AND id=$2 AND status='running'`,
    [owner, id, status, usage.cost, usage.input, usage.cached, usage.output],
  )
}

const pageSize = 25
const reportQuery = z.object({
  day: z.iso.date().default(() => shaDay()),
  search: z.string().trim().max(254).default(''),
  page: z.coerce.number().int().min(1).max(10000).default(1),
})
const topup = z.object({
  owner: uuid,
  reference: z.string().trim().min(1).max(100),
  tokens: z.number().int().positive().max(1e9),
  amountFen: z.number().int().positive().max(100000000),
})

async function movements(conn, { owner, day, page = 1, search = '' }) {
  const result = await conn.query(
    `WITH events AS (
    SELECT id,owner,created_at AS time,kind,tokens,amount_fen,CASE WHEN kind='recharge' THEN reference END AS reference FROM wallet_credits
    UNION ALL SELECT id,owner,started_at,'usage',-token_debit,0,NULL FROM generation WHERE token_debit>0)
    SELECT e.id,e.time,e.kind,e.tokens::float8,e.amount_fen AS "amountFen",e.reference,coalesce(a.username,a.email) AS name
    FROM events e JOIN accounts a ON a.id=e.owner WHERE ($1::uuid IS NULL OR e.owner=$1)
    AND ($2::timestamptz IS NULL OR (time >= $2 AND time < $2::timestamptz + interval '1 day'))
    AND strpos(lower(concat_ws(' ',a.username,a.email)),lower($3))>0 ORDER BY time DESC,e.id DESC LIMIT $4 OFFSET $5`,
    [owner ?? null, day ? day + 'T00:00:00+08:00' : null, search, pageSize + 1, (page - 1) * pageSize],
  )
  return { rows: result.rows.slice(0, pageSize), more: result.rows.length > pageSize }
}

export function walletRoutes(app) {
  app.post('/api/wallet/activate', async (req, res) => {
    if (!req.account.username && !req.account.email) throw new HttpError(403, '请登录注册账号后领取设备赠额。')
    const recognized = await claimDeviceCredit(db, req, req.account.id)
    if (!recognized) throw new HttpError(409, '请允许本站保存设备信息并刷新页面。')
    res.json(await walletBalance(db, req.account.id))
  })
  app.get('/api/wallet/movements', async (req, res) => {
    const { page } = reportQuery.parse(req.query)
    res.json(await movements(db, { owner: req.account.id, page }))
  })
  app.use('/api/admin', (req, _res, next) => {
    if (!canManageUsers(req.account)) throw new HttpError(403, '此页面仅对管理员开放。')
    next()
  })
  app.get('/api/admin/users', async (req, res) => {
    const { day, search, page } = reportQuery.parse(req.query)
    const from = day + 'T00:00:00+08:00'
    const { rows } = await db.query(
      `WITH activity AS (
      SELECT owner,count(*) AS calls,sum(input::bigint+cached+output) AS tokens,sum(token_debit) AS spent
      FROM generation WHERE started_at >= $1 AND started_at < $1::timestamptz + interval '1 day' GROUP BY owner
    ), payments AS (
      SELECT owner,sum(amount_fen) AS fen FROM wallet_credits WHERE kind='recharge' AND created_at >= $1
      AND created_at < $1::timestamptz + interval '1 day' GROUP BY owner
    ) SELECT a.id,coalesce(a.username,a.email) AS name,coalesce(g.calls,0)::float8 AS calls,coalesce(g.tokens,0)::float8 AS tokens,
      coalesce(g.spent,0)::float8 AS spent,coalesce(p.fen,0)::float8 AS "amountFen"
      FROM accounts a LEFT JOIN activity g ON g.owner=a.id LEFT JOIN payments p ON p.owner=a.id
      WHERE (a.username IS NOT NULL OR a.email IS NOT NULL) AND strpos(lower(concat_ws(' ',a.username,a.email)),lower($2))>0
      ORDER BY coalesce(g.calls,0) DESC,coalesce(p.fen,0) DESC,a.created_at DESC,a.id LIMIT $3 OFFSET $4`,
      [from, search, pageSize + 1, (page - 1) * pageSize],
    )
    res.json({ day, rows: rows.slice(0, pageSize), more: rows.length > pageSize })
  })
  app.get('/api/admin/movements', async (req, res) => res.json(await movements(db, reportQuery.parse(req.query))))
  app.post('/api/admin/recharges', async (req, res) => {
    const { owner, reference, tokens, amountFen } = topup.parse(req.body)
    await transaction(async (conn) => {
      if (
        !(await one(conn, 'SELECT id FROM accounts WHERE id=$1 AND (username IS NOT NULL OR email IS NOT NULL)', [
          owner,
        ]))
      )
        throw new HttpError(404, '找不到这个注册账号。')
      const created = await one(
        conn,
        `INSERT INTO wallet_credits(id,owner,kind,tokens,amount_fen,reference,actor)
        VALUES($1,$2,'recharge',$3,$4,$5,$6) ON CONFLICT(kind,reference) DO NOTHING RETURNING id`,
        [randomUUID(), owner, tokens, amountFen, reference, req.account.id],
      )
      if (!created) {
        const existing = await one(
          conn,
          "SELECT owner,tokens,amount_fen FROM wallet_credits WHERE kind='recharge' AND reference=$1",
          [reference],
        )
        if (existing.owner !== owner || Number(existing.tokens) !== tokens || existing.amount_fen !== amountFen)
          throw new HttpError(409, '该收款单号已用于另一条充值记录，请核对原单。')
      }
    })
    res.json({ ok: true })
  })
}
