import express from 'express'
import { resolve } from 'node:path'
import { ZodError } from 'zod'
import { rateLimit } from 'express-rate-limit'
import { authRoutes, identity, requireAccount } from './auth.mjs'
import { storageRoutes, permitsIntimacy } from './storage.mjs'
import { generationRoutes, recoverExpired, flushFileDeletes } from './generate.mjs'
import { backupRoutes } from './backup.mjs'
import { modelMode, storyTrialReady } from './model.mjs'
import { accountModel, modelConnectionRoutes, modelStatus } from './model-connection.mjs'
import { boundedInt, HttpError } from './util.mjs'
import { canManageUsers, identifyBrowser, walletRoutes } from './wallet.mjs'
import { limits } from '../shared/archive.mjs'

const app = express()
const dev = process.argv.includes('--dev')
const host = process.env.HOST || '127.0.0.1'
const port = boundedInt(process.env.PORT, 4173, 65535)
if (process.env.TRUST_PROXY_HOPS) app.set('trust proxy', boundedInt(process.env.TRUST_PROXY_HOPS, 1, 10))
app.disable('x-powered-by')
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store').set('X-Content-Type-Options', 'nosniff')
  const site = req.get('Sec-Fetch-Site')
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
    (site === 'cross-site' || req.get('Origin') && req.get('Origin') !== `${req.protocol}://${req.host}`)) {
    throw new HttpError(403, '请求来源无效。')
  }
  next()
})
app.use('/api', rateLimit({ windowMs: 60_000, limit: 360, message: { error: '请求过于频繁，请稍后再试。' } }))
app.use('/api', identity, accountModel)
app.post('/api/imports', requireAccount, express.json({ limit: limits.request }))
app.use('/api', express.json({ limit: '34mb' }))
app.get('/api/bootstrap', (req, res) => {
  identifyBrowser(req,res)
  res.json({
  admin: canManageUsers(req.account),
  account: req.account ? { id: req.account.id, email: req.account.email, username: req.account.username } : null, ...modelStatus(req.modelSettings), guest: process.env.ALLOW_GUEST !== '0',
  intimate: !!req.account && permitsIntimacy(req.account), storyTrial: storyTrialReady, beta: true,
  })
})
authRoutes(app)
modelConnectionRoutes(app)
app.use('/api', requireAccount)
walletRoutes(app)
storageRoutes(app)
generationRoutes(app)
backupRoutes(app)
app.use('/api', (_req, res) => res.status(404).json({ error: '找不到此接口。' }))
app.use('/api', (error, _req, res, _next) => {
  if (res.headersSent) return res.end()
  const status = error.status ?? (error instanceof ZodError ? 400 : 500)
  const message = error instanceof HttpError ? error.message
    : status === 413 ? '文件或请求超过上传上限，请分批处理。'
      : status === 400 ? '输入格式或长度不符合要求，请检查后重试。' : '服务暂时无法处理请求。'
  if (status === 500) console.error('request failed', { name: error.name, code: error.code, stack: error.stack?.split('\n').slice(1, 4).join('\n') })
  res.status(status).json({ error: message, details: error.details })
})
if (dev) {
  const { createServer } = await import('vite')
  const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' })
  app.use(vite.middlewares)
} else {
  app.use(express.static(resolve('dist')))
  app.get('/{*rest}', (_req, res) => res.sendFile(resolve('dist/index.html')))
}
const upkeep = () => Promise.allSettled([recoverExpired(), flushFileDeletes()])
await upkeep()
setInterval(upkeep, 60000).unref()
app.listen(port, host, () => console.log(`DeepRechat http://${host}:${port} · ${modelMode()}`))
