import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { db, one, seal, transaction, unseal } from './db.mjs'
import { platformGateway, guestConnection, compatibleModel, verifiedCompatibleModel, credentialId, modelMode, modelSource, modelTools, platformCredential, verifyModelKey, withModelKey } from './model.mjs'
import { compatibleBase, verifyCompatible } from './compatible-model.mjs'
import { requireAccount } from './auth.mjs'
import { HttpError } from './util.mjs'

const key = z.string().trim().min(8).max(512).regex(/^[!-~]+$/)
const provider = z.enum(['deepseek', 'compatible'])
const target = z.object({ provider: z.enum(['compatible','deepseek','platform']) })
const input = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal('deepseek'), key }),
  z.object({ provider: z.literal('compatible'), key, baseURL: z.string().trim().max(500),
    model: z.string().trim().min(1).max(200).regex(/^[\w./:@-]+$/u), allowPlainHttp: z.boolean().default(false) }),
])
const checks = rateLimit({
  windowMs: 60_000,
  limit: 8,
  message: { error: '验证次数过多，请稍后重试。' },
})

async function readConfig(conn, owner) {
  const row = await one(conn, 'SELECT payload FROM model_connections WHERE owner=$1', [owner])
  const saved = row ? unseal(row.payload) : null
  if (!saved?.active && saved?.key) return { active: 'deepseek', official: { key: saved.key } }
  return saved ?? { active: 'deepseek' }
}

const activeCredentials = config => config.active === 'platform' ? undefined : config.active === 'compatible' && config.custom
  ? { ...config.custom, kind: 'compatible' } : config.official?.key

export async function accountModel(req, _res, next) {
  if (!req.account) return withModelKey(guestConnection,next)
  req.modelSettings = await readConfig(db, req.account.id)
  withModelKey(activeCredentials(req.modelSettings) ?? (req.account.email || req.account.username ? platformGateway : guestConnection), next)
}

export function modelStatus(config) {
  const custom = config?.custom
  return { mode: modelMode(), source: modelSource(), provider: compatibleModel() ? 'compatible' : 'deepseek',
    tools: modelTools(),
    platformModel: platformGateway?.model ?? (platformCredential() ? 'deepseek-flash' : null),
    connections: { platform: !!platformGateway || !!platformCredential(), deepseek: !!config?.official,
      compatible: custom ? { baseURL: custom.baseURL, model: custom.model, thinking: verifiedCompatibleModel(custom) } : null } }
}

async function change(account, update) {
  const owner = account.id
  const saved = await transaction(async conn => {
    // Lock even when the account has never saved a connection.
    await one(conn, 'SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [owner])
    const config = await readConfig(conn, owner)
    update(config)
    if (!config.official && !config.custom) {
      await conn.query('DELETE FROM model_connections WHERE owner=$1', [owner])
    } else {
      await conn.query(`
        INSERT INTO model_connections(owner,credential,payload) VALUES($1,$2,$3)
        ON CONFLICT(owner) DO UPDATE SET credential=excluded.credential,payload=excluded.payload`,
      [owner, credentialId(config.official?.key) ?? 'compatible-only', seal({ ...config, key: config.official?.key })])
    }
    return config
  })
  return withModelKey(activeCredentials(saved) ?? (account.email || account.username ? platformGateway : guestConnection), () => modelStatus(saved))
}

export function modelConnectionRoutes(app) {
  app.put('/api/model-connection', requireAccount, checks, async (req, res) => {
    const { provider: type, ...data } = input.parse({ provider: 'deepseek', ...req.body })
    if (type === 'compatible') {
      data.baseURL = compatibleBase(data.baseURL, data.allowPlainHttp)
      await verifyCompatible(data, verifiedCompatibleModel(data) ? false : undefined)
    } else {
      await verifyModelKey(data.key)
    }
    const result = await change(req.account, config => {
      if (type === 'compatible') config.custom = data
      else config.official = data
      config.active = type
    })
    res.json(result)
  })
  app.patch('/api/model-connection', requireAccount, async (req, res) => {
    const { provider: type } = target.parse(req.body)
    const result = await change(req.account, config => {
      if (type === 'compatible' && !config.custom) throw new HttpError(409, '请先配置第三方 API。')
      if (type === 'platform' && (!req.account.email && !req.account.username || !platformGateway && !platformCredential())) throw new HttpError(409,'本站模型暂未开放。')
      config.active = type
    })
    res.json(result)
  })
  app.delete('/api/model-connection', requireAccount, async (req, res) => {
    const type = provider.parse(req.query.provider ?? 'deepseek')
    const result = await change(req.account, config => {
      if (type === 'compatible') {
        delete config.custom
        if (config.active === 'compatible') config.active = 'deepseek'
      } else {
        delete config.official
      }
    })
    res.json(result)
  })
}
