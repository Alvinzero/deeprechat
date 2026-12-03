import assert from 'node:assert/strict'
import { randomUUID, scryptSync } from 'node:crypto'
import { test } from 'node:test'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'

test('用户名登录、设备与账号双重限领、站点扣量、充值幂等和后台隔离', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'deeprechat-wallet-'))
  process.env.DATA_DIR = dir
  process.env.DATABASE_URL = ''
  const { db } = await import('../server/db.mjs')
  const admin = randomUUID(),
    password = 'testpass'
  const encoded = 'test:' + scryptSync(password, 'test', 64).toString('hex')
  await db.query('INSERT INTO accounts(id,username,password) VALUES($1,$2,$3)', [admin, 'operator', encoded])
  await db.close()
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise((resolve) => socket.close(resolve))
  const base = 'http://127.0.0.1:' + port + '/api'
  const service = spawn(process.execPath, ['--import', './test/fake-model.mjs', 'server/index.mjs'], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      COOKIE_SECURE: '0',
      ADMIN_ACCOUNT_ID: admin,
      PLATFORM_MODEL_URL: 'https://gateway.fixture.test/team/v1',
      PLATFORM_MODEL_NAME: 'deepseek-v4.1-flash',
      PLATFORM_MODEL_KEY: 'sk-compatible-fixture',
      DEEPSEEK_API_KEY: '',
      COMPATIBLE_PUBLIC_GATEWAYS: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  t.after(async () => {
    if (service.exitCode === null) {
      service.kill()
      await once(service, 'exit')
    }
    await rm(dir, { recursive: true, force: true })
  })
  for (let attempt = 0; attempt < 120; attempt++) {
    if (
      await fetch(base + '/bootstrap')
        .then((r) => r.ok)
        .catch(() => false)
    )
      break
    await new Promise((resolve) => setTimeout(resolve, 45))
  }
  function browser() {
    const jar = new Map()
    return async (path, body, status = 200, method = body === undefined ? 'GET' : 'POST') => {
      const res = await fetch(base + path, {
        method,
        headers: { Cookie: [...jar.values()].join('; '), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      for (const cookie of res.headers.getSetCookie()) {
        const pair = cookie.split(';')[0]
        jar.set(pair.split('=')[0], pair)
      }
      const text = await res.text()
      assert.equal(res.status, status, text)
      if (res.headers.get('content-type')?.includes('text/event-stream'))
        return text
          .split('\n\n')
          .filter((s) => s.startsWith('data: '))
          .map((s) => JSON.parse(s.slice(6)))
      return JSON.parse(text)
    }
  }
  const alice = browser(),
    secondDevice = browser(),
    operator = browser()
  await alice('/bootstrap')
  await alice('/auth/guest', {})
  await alice('/wallet/activate', {}, 403)
  assert.equal((await alice('/bootstrap')).mode, 'demo')
  await alice('/auth/register', { identifier: 'shortpass', password: '1234567' }, 400)
  const user = await alice('/auth/register', { identifier: 'alice', password })
  assert.equal((await alice('/quota')).wallet.remaining, 10_000_000)
  await alice('/admin/users', undefined, 403)
  await alice('/admin/recharges', { owner: user.id, tokens: 9999, amountFen: 100, reference: 'forbidden' }, 403)
  await Promise.all([alice('/wallet/activate', {}), alice('/wallet/activate', {})])
  await secondDevice('/bootstrap')
  await secondDevice('/auth/login', { identifier: 'ALICE', password })
  assert.equal((await secondDevice('/wallet/activate', {})).credited, 10_000_000)
  assert.deepEqual((await alice('/bootstrap')).tools, { thinking: true, search: false, attachments: 'image-text' })
  const chat = await alice('/chats', {})
  const request = {
    id: randomUUID(),
    content: '你好',
    anchor: null,
    options: { thinking: false, urls: false, search: false },
  }
  const path = '/chats/' + chat.id + '/generate'
  const stream = await alice(path, request)
  assert.match(stream.at(-1).final.messages.at(-1).text, /第三方回复/)
  assert(!stream.some(event => event.kind === 'thinking'))
  await alice(path, request)
  assert.equal((await alice('/quota')).wallet.spent, 16)
  const anchor = stream.at(-1).final.current
  const thought = await alice(path, { ...request, id: randomUUID(), anchor, options: { ...request.options, thinking: true } })
  assert(thought.some(event => event.kind === 'thinking'))
  assert.equal(thought.at(-1).final.messages.at(-1).status, 'done')
  await alice(path, { ...request, id: randomUUID(), anchor: thought.at(-1).final.current,
    options: { ...request.options, search: true } }, 400)
  const unrelatedModel = await alice('/model-connection', {
    provider: 'compatible', baseURL: 'https://93.184.216.34/team/v1', model: 'deepseek-v4.1-flash', key: 'sk-compatible-fixture',
  }, 200, 'PUT')
  assert.deepEqual(unrelatedModel.tools, { thinking: false, search: false, attachments: 'text' })
  const customModel = await alice('/model-connection', {
    provider: 'compatible', baseURL: 'https://gateway.fixture.test/team/v1/chat/completions/', model: 'deepseek-v4.1-flash', key: 'sk-compatible-fixture',
  }, 200, 'PUT')
  assert.equal(customModel.source, 'personal')
  assert.equal(customModel.connections.compatible.thinking, true)
  assert.deepEqual(customModel.tools, { thinking: true, search: false, attachments: 'image-text' })
  const customChat = await alice('/chats', {})
  const customStream = await alice('/chats/' + customChat.id + '/generate', {
    ...request, id: randomUUID(), options: { ...request.options, thinking: true },
  })
  assert(customStream.some(event => event.kind === 'thinking'))
  const customPath = '/chats/' + customChat.id + '/generate'
  const current = customStream.at(-1).final.current
  const image = { name: '颜色.png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=' }
  const csv = { name: '业务.csv', data: Buffer.from('编号,数量\nBLUE-7781,15').toString('base64') }
  const rejected = await alice(customPath, { ...request, id: randomUUID(), anchor: current,
    files: [{ name: '报价.pdf', data: Buffer.from('%PDF-1.4').toString('base64') }] }, 400)
  assert.match(rejected.error, /文档请使用官方 DeepSeek/)
  const sent = await alice(customPath, { ...request, id: randomUUID(), anchor: current, files: [image, csv] })
  const attached = sent.at(-1).final
  assert.match(attached.messages.at(-1).text, /已收到图片/)
  assert.match(attached.messages.at(-1).text, /BLUE-7781,15/)
  const again = await alice(customPath, { ...request, id: randomUUID(), anchor: attached.current, action: 'regenerate' })
  assert.match(again.at(-1).final.messages.at(-1).text, /已收到图片/)
  const [, savedText] = attached.messages.at(-2).files
  const reused = await alice(customPath, { ...request, id: randomUUID(), anchor: again.at(-1).final.current, reuse: [savedText.id] })
  assert.match(reused.at(-1).final.messages.at(-1).text, /BLUE-7781,15/)
  assert.equal((await alice('/quota')).wallet.spent, 32)

  const personalModel = await alice('/model-connection', { key: 'sk-local-fixture-b' }, 200, 'PUT')
  assert.deepEqual(personalModel.tools, { thinking: true, search: true, attachments: 'official' })
  const another = await alice('/chats', {})
  await alice('/chats/' + another.id + '/generate', { ...request, id: randomUUID() })
  assert.equal((await alice('/quota')).wallet.spent, 32)
  const switched = await alice('/model-connection', { provider: 'platform' }, 200, 'PATCH')
  assert.equal(switched.source, 'platform')
  assert(!JSON.stringify(switched).includes('sk-compatible-fixture'))
  await alice('/auth/logout', {})
  const other = await alice('/auth/register', { identifier: 'second', password })
  assert.equal((await alice('/wallet/activate', {})).credited, 0)
  const blocked = await alice('/chats', {})
  await alice('/chats/' + blocked.id + '/generate', { ...request, id: randomUUID() }, 402)
  await operator('/bootstrap')
  await operator('/auth/login', { identifier: 'operator', password })
  assert.equal((await operator('/bootstrap')).admin, true)
  const order = { owner: other.id, tokens: 16, amountFen: 850, reference: 'paid-order-01' }
  await Promise.all([operator('/admin/recharges', order), operator('/admin/recharges', order)])
  await operator('/admin/recharges', { ...order, amountFen: 1 }, 409)
  assert.equal((await alice('/quota')).wallet.remaining, 16)
  await alice('/chats/' + blocked.id + '/generate', { ...request, id: randomUUID() })
  assert.equal((await alice('/quota')).wallet.remaining, 0)
  const report = await operator('/admin/users?search=alice')
  assert.deepEqual(report.rows, [{ id: user.id, name: 'alice', calls: 7, tokens: 126, spent: 32, amountFen: 0 }])
  assert.equal((await operator('/admin/users?search=second')).rows[0].amountFen, 850)
  const log = await operator('/admin/movements?search=second')
  assert.deepEqual(log.rows.map((row) => row.kind).sort(), ['recharge', 'usage'])
  assert.equal((await operator('/admin/movements?day=2000-01-01')).rows.length, 0)
  const personal = await alice('/wallet/movements')
  assert(personal.rows.every((row) => row.name === 'second'))
})
