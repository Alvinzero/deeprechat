import assert from 'node:assert/strict'
import { test, before, after } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { parseArchive } from '../shared/archive.mjs'
import { zipSync } from 'fflate'
import { groupChatHistory } from '../shared/chat-history.mjs'
import { presetRoles } from '../shared/preset-roles.mjs'
import { ancestors, roleAt, storyPath } from '../shared/conversation.mjs'
import { contextFor } from '../server/model.mjs'
import { archive, session, question, answer, records } from './fixtures.mjs'

const options = { thinking: false, search: false, urls: false }
let service, root, url, output = ''

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'xuyu-test-'))
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const { port } = socket.address()
  await new Promise(resolve => socket.close(resolve))
  url = 'http://127.0.0.1:' + port
  service = spawn(process.execPath, ['--import', './test/fake-model.mjs', 'server/index.mjs'], {
    env: { ...process.env, DEEPSEEK_API_KEY: '', DATABASE_URL: '', DATA_KEY: '', HOST: '127.0.0.1', PORT: String(port), DATA_DIR: root, TRUST_PROXY_HOPS: '1',
      COMPATIBLE_PUBLIC_GATEWAYS: '0', COMPATIBLE_HTTP_ORIGINS: 'http://gateway.fixture.test:8788,http://127.0.0.1:8788,http://private.fixture.test:8788',
      COMPATIBLE_HTTPS_IP_ORIGINS: 'https://93.184.216.34:8788,https://127.0.0.1:8788' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  for (const stream of [service.stdout, service.stderr]) stream.on('data', data => { output += String(data) })
  for (let i = 0; i < 100; i++) {
    if (await fetch(url + '/api/bootstrap').then(response => response.ok).catch(() => false)) return
    if (service.exitCode !== null) break
    await new Promise(resolve => setTimeout(resolve, 45))
  }
  throw new Error('测试服务未启动：' + output)
})

after(async () => {
  if (service?.exitCode === null) { service.kill(); await once(service, 'exit') }
  if (root) await rm(root, { force: true, recursive: true })
})

function client(ip) {
  const cookies = new Map()
  return async (path, body, method = body === undefined ? 'GET' : 'POST', status = 200) => {
    const response = await fetch(url + '/api' + path, {
      method, headers: { Cookie: [...cookies.values()].join('; '), 'Content-Type': 'application/json', ...(ip && { 'X-Forwarded-For': ip }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    for (const value of response.headers.getSetCookie()) {
      const pair = value.split(';')[0]
      cookies.set(pair.split('=')[0],pair)
    }
    assert.equal(response.status, status, await response.clone().text())
    const type = response.headers.get('Content-Type') || ''
    if (type.includes('application/json')) return response.json()
    if (type.includes('text/event-stream')) {
      return (await response.text()).split('\n\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
    }
    return Buffer.from(await response.arrayBuffer())
  }
}
const file = bytes => new File([bytes], 'deepseek_data-example.zip')
async function importSpec(rows, options = {}) {
  return { id: randomUUID(), ...options, entries: await Promise.all(rows.map(async row => ({
    raw: row.raw, images: await Promise.all(row.images.map(async image => ({ path: image.path, data: Buffer.from(await image.blob.arrayBuffer()).toString('base64') }))),
  }))) }
}
const generate = (client, chat, body) => client('/chats/' + chat.id + '/generate', {
  id: randomUUID(), anchor: chat.current, options, ...body,
})

test('ZIP 校验并保留版本、消息树、图片和缺失文件', async () => {
  const data = await parseArchive(file(archive()))
  assert.deepEqual(data.map(row => [row.id, row.count, row.branches, row.missing]), [
    ['story', 6, 2, 0], ['ordinary', 2, 1, 0], ['artifact', 2, 1, 1],
  ])
  assert.equal(data[2].images[0].mime, 'image/png')
  await assert.rejects(parseArchive(file(archive(records, 4))), /归档版本为 4/)
  await assert.rejects(parseArchive(file(archive().slice(0, -9))), /archive/i)
  await assert.rejects(parseArchive(file(archive([session('broken', '损坏', [question(1, 9, '失去了父节点')])]))), /父子关系/)
})

test('支持编辑第一条提问产生的多个根分支，并保留当前分支', async () => {
  const original = session('edited-root', '分支验收', [
    answer(4, 3, '修改后的回复'),
    question(1, null, '原提问'),
    question(3, null, '修改后的提问'),
    answer(2, 1, '原回复'),
  ], 2)
  const rows = await parseArchive(file(archive([original])))
  assert.equal(rows[0].branches, 2)
  assert.equal(rows[0].count, 4)
  assert.deepEqual(rows[0].raw.messages.map(node => node.id), [4, 1, 3, 2])

  const alice = client()
  await alice('/auth/guest', {})
  const result = await alice('/imports', await importSpec(rows))
  const id = result.added[0].id
  const imported = await alice('/chats/' + id)
  assert.deepEqual(ancestors(imported).map(node => node.sourceId), [1, 2])
  const next = imported.messages.find(node => node.sourceId === 4)
  const switched = await alice('/chats/' + id, { action: 'select', node: next.id }, 'PATCH')
  assert.deepEqual(ancestors(switched).map(node => node.sourceId), [3, 4])
})

test('并发选择追加、冲突副本、实际附件、重试及账户隔离', async () => {
  const alice = client(), bob = client()
  await alice('/auth/guest', {})
  await bob('/auth/guest', {})
  const regular = await alice('/chats', {})
  const rows = await parseArchive(file(archive()))
  const request = await importSpec([rows[0], rows[2]])
  const [first, second] = await Promise.all([alice('/imports', request), alice('/imports', { ...request, id: randomUUID() })])
  assert.equal(first.added.length + second.added.length, 2)
  const success = first.added.length ? first : second
  const listing = await alice('/chats')
  assert.equal(listing.length, 3)
  assert(listing.some(item => item.id === regular.id))
  const chat = await alice('/chats/' + success.added[0].id)
  assert.match(ancestors(chat).at(-1).text, /周六下午/)
  const changed = await importSpec([{ ...rows[0], raw: { ...rows[0].raw, title: '改过的标题' } }])
  assert.equal((await alice('/imports', changed)).conflicts.length, 1)
  assert.equal((await alice('/imports', { ...changed, conflict: 'copy' })).added.length, 1)
  assert.equal((await alice('/imports', { ...changed, conflict: 'copy' })).added.length, 1)
  const valid = await importSpec([rows[1]])
  await alice('/imports', { ...valid, entries: [valid.entries[0], { raw: { ...rows[2].raw, id: 'error', current_message_id: 101 }, images: [] }] }, 'POST', 400)
  assert(!(await alice('/chats')).some(item => item.title === rows[1].title))
  await bob('/chats/' + chat.id, undefined, 'GET', 404)
  const attachment = await alice('/chats/' + success.added[1].id)
  const asset = attachment.messages[0].files[0].id
  assert.equal((await alice('/files/' + asset))[0], 137)
  await bob('/files/' + asset, undefined, 'GET', 404)
  const backup = await alice('/export')
  assert.equal(backup.attachments.length, 1)
  assert.equal(backup.conversations.find(item => item.id === chat.id).raw.current_message_id, 4)
})

test('导入的官网会话保留思考与搜索、浏览、页内查找的原始顺序', async () => {
  const alice = client()
  await alice('/auth/guest', {})
  const reply = {
    ...answer(2, 1, ''), thinking_enabled: true, search_enabled: true,
    fragments: [
      { type: 'THINK', content: '先搜索。', elapsed_secs: 1.5 },
      { type: 'TOOL_SEARCH', queries: ['新闻'], results: [{
        url: 'https://example.test/news', title: '示例来源', site_name: '示例站点', snippet: '查询命中', published_at: null,
      }] },
      { type: 'THINK', content: '再核对。', elapsed_secs: 1 },
      { type: 'TOOL_OPEN', status: 'FINISHED', url: 'https://example.test/news', title: '示例来源', published_at: null },
      { type: 'TOOL_FIND', status: 'NO_RESULT', pattern: '日期' },
      { type: 'RESPONSE', content: '核对完成。' },
    ],
  }
  const original = session('thinking', '思考归档', [question(1, null, '请查询'), reply])
  const imported = await alice('/imports', await importSpec(await parseArchive(file(archive([original])))))
  const path = '/chats/' + imported.added[0].id
  const saved = (await alice(path)).messages.at(-1)
  assert.deepEqual(saved.process.map(entry => entry.action ?? entry.kind), ['thinking', 'search', 'thinking', 'open_page', 'find_in_page'])
  assert.equal(saved.process[1].links[0].site, '示例站点')
  assert.equal(saved.process[4].state, 'failed')
  assert.equal(saved.thinkingMs, 2500)

  const backup = await alice('/export?chat=' + imported.added[0].id)
  const old = backup.conversations[0].messages.at(-1)
  delete old.process
  delete old.options
  delete old.thinkingMs
  const restored = await alice('/restore', { payload: JSON.stringify(backup) })
  assert.equal(restored.conversations, 1)
  const legacy = (await alice('/chats')).find(item => item.id !== imported.added[0].id)
  const reloaded = (await alice('/chats/' + legacy.id)).messages.at(-1)
  assert.deepEqual(reloaded.process, saved.process)
  assert.equal(reloaded.thinkingMs, saved.thinkingMs)
})

test('账号升级保留数据，流式回复、分支、角色版本和记忆相互隔离', async () => {
  const alice = client(), otherDevice = client()
  await alice('/auth/guest', {})
  const registration = { email: 'sample@example.test', password: 'fake-fixture-1234' }
  const card = await alice('/characters', { name: '阿岚', description: '修复古籍的人', nickname: '小满' })
  let chat = await alice('/chats', { card: card.id })
  const first = await generate(alice, chat, { content: '我们什么时候还书？' })
  assert(first.some(event => event.delta))
  chat = first.at(-1).final
  assert.match(chat.messages.at(-1).text, /小满/)
  assert.equal(roleAt(chat).version, 1)
  const firstLeaf = chat.current
  chat = await alice('/chats/' + chat.id, { action: 'pin', node: chat.messages[0].id, value: '周六归还《山海经》。' }, 'PATCH')
  await alice('/characters/' + card.id, { ...card, nickname: '满满' }, 'PATCH')
  assert.equal(roleAt(await alice('/chats/' + chat.id)).nickname, '小满')
  chat = await alice('/chats/' + chat.id, { action: 'bind', card: card.id }, 'PATCH')
  chat = (await generate(alice, chat, { content: '我该带什么？' })).at(-1).final
  assert.match(chat.messages.at(-1).text, /满满/)
  assert.equal(roleAt(chat).version, 2)
  chat = (await generate(alice, chat, { action: 'regenerate', anchor: firstLeaf })).at(-1).final
  assert.equal(roleAt(chat).version, 1)
  assert.equal(chat.messages.filter(node => node.parent === chat.messages[0].id).length, 2)
  chat = await alice('/chats/' + chat.id, { action: 'exclude', node: chat.messages[0].id }, 'PATCH')
  assert.equal(chat.memories.length, 0)
  await alice('/auth/register', registration)
  await otherDevice('/auth/login', registration)
  assert.equal((await otherDevice('/chats/' + chat.id)).messages.length, 5)
  await alice('/chats/' + chat.id, undefined, 'DELETE')
  await otherDevice('/chats/' + chat.id, undefined, 'GET', 404)
})

test('21 万字归档在裁剪后取到早期约定并生成可清除摘要', async () => {
  const alice = client()
  await alice('/auth/guest', {})
  const messages = [question(1, null, '什么时候归还镇馆古籍？'), answer(2, 1, '我们约好周六归还镇馆古籍《山海经》。')]
  for (let i = 1; i <= 120; i++) {
    messages.push(question(i * 2 + 1, i * 2, ('雨滴落在墙上。我们去走廊修理书架。').repeat(53)))
    messages.push(answer(i * 2 + 2, i * 2 + 1, ('之后在灯下整理工具。把旧纸分成了三摞。').repeat(59)))
  }
  assert(messages.map(message => message.fragments[0].content).join('').length > 210000)
  const rows = await parseArchive(file(archive([session('long', '修复室的冬天', messages)])))
  const data = await alice('/imports', await importSpec(rows))
  let chat = await alice('/chats/' + data.added[0].id)
  assert.equal(ancestors(chat).length, messages.length)
  chat = (await generate(alice, chat, { content: '提醒一下，哪天归还镇馆古籍？' })).at(-1).final
  const reply = chat.messages.at(-1)
  assert.equal(reply.trimmed, true)
  assert.match(reply.text, /周六/)
  assert(reply.excerpts.includes(chat.messages[1].id))
  const summarized = await alice('/chats/' + chat.id + '/summarize', { id: randomUUID(), consent: true })
  assert(summarized.summaries[0].coverage.length > 0)
  const cleared = await alice('/chats/' + chat.id, { action: 'clearSummaries' }, 'PATCH')
  assert.equal(cleared.summaries.length, 0)
})

test('备份恢复原消息树和附件，重复恢复幂等，删除后资料不可访问', async () => {
  const alice = client(), bob = client()
  await alice('/auth/guest', {})
  await bob('/auth/guest', {})
  const rows = await parseArchive(file(archive()))
  const seeded = await alice('/imports', await importSpec([rows[0], rows[2]]))
  const id = seeded.added[0].id
  const card = await alice('/characters', { name: '测试角色', description: '分支内的人物' })
  await alice('/chats/' + id, { action: 'bind', card: card.id }, 'PATCH')
  const draft = await alice('/chats/' + id + '/character-draft', { id: randomUUID(), consent: true })
  assert(draft.examples.includes('周六'))
  const raw = JSON.stringify(await alice('/export'))
  assert.deepEqual(await bob('/restore', { payload: raw }).then(({ time, ...result }) => result),
    { conversations: 2, characters: 1, attachments: 1 })
  assert.equal((await bob('/restore', { payload: raw })).repeated, true)
  assert.equal((await bob('/chats')).length, 2)
  const listing = await bob('/chats')
  const restored = await bob('/chats/' + listing.find(item => item.title === rows[0].title).id)
  assert.notEqual(restored.id, id)
  assert.equal(restored.messages.length, 6)
  assert.equal(roleAt(restored).name, card.name)
  const files = await bob('/chats/' + listing.find(item => item.title === rows[2].title).id)
  const asset = files.messages[0].files[0].id
  assert.equal((await bob('/files/' + asset))[0], 137)
  await bob('/data', { confirmation: '删除' }, 'DELETE')
  assert.deepEqual(await bob('/chats'), [])
  await bob('/files/' + asset, undefined, 'GET', 404)
})

test('停止、请求重试和亲密角色资格保护', async () => {
  const alice = client()
  await alice('/auth/guest', {})
  await alice('/characters', { name: '资格检查', description: '你是我的虚拟伴侣' }, 'POST', 403)
  const chat = await alice('/chats', {})
  const id = randomUUID()
  const request = { id, options, content: '验证停止和重试。' }
  const running = generate(alice, chat, request)
  for (let i = 0; i < 50; i++) {
    const state = await alice('/chats/' + chat.id)
    if (state.status === 'generating') break
    await new Promise(resolve => setTimeout(resolve, 4))
  }
  assert.equal((await alice('/chats/' + chat.id + '/stop', {}, 'POST')).active, true)
  const stopped = (await running).at(-1).final
  assert.equal(stopped.messages.at(-1).status, 'stopped')
  const repeated = await generate(alice, stopped, request)
  assert.equal(repeated.chat.messages.length, 2)
})

test('个人 Key 验证、隔离、替换与断开贯通真实请求分支', async () => {
  const alice = client()
  const bob = client()
  await alice('/model-connection', { key: 'sk-local-fixture-a' }, 'PUT', 401)
  await alice('/auth/guest', {})
  await bob('/auth/guest', {})
  await alice('/model-connection', { key: 'sk-fixture-rejected' }, 'PUT', 422)
  assert.equal((await alice('/bootstrap')).mode, 'demo')

  const a = await alice('/model-connection', { key: 'sk-local-fixture-a' }, 'PUT')
  assert.deepEqual([a.mode, a.source, a.provider], ['live', 'personal', 'deepseek'])
  await bob('/model-connection', { key: 'sk-local-fixture-b' }, 'PUT')
  assert.equal((await alice('/bootstrap')).source, 'personal')
  assert.equal(JSON.stringify(await alice('/export')).includes('sk-local-fixture'), false)

  const chat = await alice('/chats', {})
  const bobChat = await bob('/chats', {})
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=', 'base64')
  const [first, other] = await Promise.all([
    generate(alice, chat, { content: '请看附件。', files: [{ name: 'fixture.png', data: png.toString('base64') }] }),
    generate(bob, bobChat, { content: '另一个账号' }),
  ])
  assert.equal(first.at(-1).final.messages.at(-1).text, '测试模型回复 a（附件已读取）')
  assert.equal(other.at(-1).final.messages.at(-1).text, '测试模型回复 b')
  assert.equal((await alice('/quota')).remaining, (await alice('/quota')).limit)
  await alice('/model-connection', { key: 'sk-fixture-rejected' }, 'PUT', 422)
  assert.equal((await alice('/bootstrap')).source, 'personal')
  await alice('/model-connection', { key: 'sk-local-fixture-b' }, 'PUT')
  const next = await generate(alice, first.at(-1).final, { content: '换 Key 后继续读同一图片。' })
  const afterSwitch = next.at(-1).final
  assert.equal(afterSwitch.messages.at(-1).text, '测试模型回复 b（附件已读取）')
  const retry = await generate(alice, afterSwitch, {
    action: 'regenerate', options: { thinking: true, search: true, urls: false },
  })
  assert(retry.some(event => event.kind === 'thinking' && event.delta))
  assert(retry.some(event => event.tool?.kind === 'search' && event.tool.links.length === 28))
  assert(retry.some(event => event.tool?.kind === 'read' && event.tool.links[0]?.title === '本地验收来源 1'))
  const finalReply = retry.at(-1).final.messages.at(-1)
  const { answerSources, groupReplyProcess, replyProcess } = await import('../shared/reply-process.mjs')
  const steps = groupReplyProcess(replyProcess(finalReply))
  assert.deepEqual(steps.map(entry => entry.action ?? entry.kind), ['thinking', 'search', 'thinking', 'open_page', 'thinking'])
  assert.equal(steps[1].calls[0].links[0].site, '示例新闻')
  assert.deepEqual(steps[3].calls.map(entry => entry.links[0].url), Array.from({ length: 7 }, (_, i) => 'https://example.test/news/' + (i + 1)))
  assert(finalReply.thinkingMs >= 0)
  assert.equal(finalReply.citations[0].url, 'https://example.test/news/1')
  const { sources, marks } = answerSources(finalReply)
  assert.equal(sources.length, 4)
  assert.deepEqual(marks.map(mark => mark.indexes), [[1, 2, 3], [4]])
  assert.equal(finalReply.text.slice(marks[0].offset), '\n\n- 后续进展已由**原文**确认。')
  assert.equal(marks[1].offset, finalReply.text.length)
  const fetched = await alice('/chats/' + chat.id)
  assert.deepEqual(fetched.messages.at(-1).process, finalReply.process)
  const backup = await alice('/export?chat=' + chat.id)
  assert.deepEqual(backup.conversations[0].messages.at(-1).process, finalReply.process)
  await bob('/restore', { payload: JSON.stringify(backup) })
  const restored = (await bob('/chats')).find(item => item.id !== bobChat.id)
  assert.deepEqual(answerSources((await bob('/chats/' + restored.id)).messages.at(-1)).marks, marks)
  const removed = await alice('/model-connection', undefined, 'DELETE')
  assert.deepEqual([removed.mode, removed.source, removed.provider], ['demo', 'demo', 'deepseek'])
  assert.equal((await alice('/bootstrap')).mode, 'demo')
  assert.equal((await bob('/bootstrap')).mode, 'live')
})

test('文本、表格和旧版文档通过附件链路，并校验伪装格式和大小', async () => {
  const alice = client()
  await alice('/auth/guest', {})
  await alice('/model-connection', { key: 'sk-local-fixture-a' }, 'PUT')
  const chat = await alice('/chats', {})
  const files = [
    { name: '清单.csv', data: Buffer.from('品名,数量\n咖啡,3').toString('base64'), layout: true },
    { name: '工作簿.xlsx', data: Buffer.from(zipSync({ 'xl/workbook.xml': Buffer.from('<workbook/>') })).toString('base64') },
    { name: '说明.pdf', data: Buffer.from('%PDF-1.7\nfixture').toString('base64'), layout: true },
  ]
  const result = (await generate(alice, chat, { files })).at(-1).final
  assert.match(result.messages.at(-1).text, /附件已读取/)
  const metadata = result.messages[0].files
  assert.deepEqual(metadata.map(file => file.image), [false, false, false])
  assert.equal((await alice('/files/' + metadata[1].id)).toString('base64'), files[1].data)
  const backup = await alice('/export?chat=' + chat.id)
  assert.equal((await alice('/restore', { payload: JSON.stringify(backup) })).attachments, 3)
  for (const invalid of [
    [{ name: '伪装.docx', data: files[1].data }],
    [{ name: '过大.txt', data: Buffer.alloc(8 * 1024 * 1024 + 1, 65).toString('base64') }],
    Array.from({ length: 3 }, (_, i) => ({ name: i + '.txt', data: Buffer.alloc(7 * 1024 * 1024, 65).toString('base64') })),
  ]) {
    await alice('/chats/' + chat.id + '/generate', {
      id: randomUUID(), options, anchor: result.current, content: '验证拒绝', files: invalid,
    }, 'POST', 400)
  }
  assert.equal((await alice('/chats/' + chat.id)).messages.length, 2)
})

test('预设角色即点即聊，保留分支、快照和备份，且不创建个人卡片', async () => {
  const alice = client()
  await alice('/auth/guest', {})
  for (const preset of presetRoles) {
    if (preset.intimate) { await alice('/chats', { card: preset.id }, 'POST', 403); continue }
    const chat = await alice('/chats', { card: preset.id })
    assert.equal(roleAt(chat).opening, preset.opening)
  }
  let chat = await alice('/chats', { card: presetRoles[0].id })
  chat = (await generate(alice, chat, { content: '我们来练习点咖啡。' })).at(-1).final
  assert.equal(chat.messages[0].persona.name, '英语陪练')
  assert.match(chat.title, /英语陪练/)
  chat = await alice('/chats/' + chat.id, { action: 'bind', card: presetRoles[1].id }, 'PATCH')
  assert.equal(roleAt(chat).name, '写作搭档')
  const backup = await alice('/export?chat=' + chat.id)
  assert.equal((await alice('/restore', { payload: JSON.stringify(backup) })).characters, 0)
  assert.deepEqual(await alice('/characters'), [])
})

test('第三方 Key 验证、流式对话、保存双配置、切换和按账号隔离', async () => {
  const alice = client('192.0.2.11'), bob = client('192.0.2.12')
  const path = '/model-connection'
  const settings = { provider: 'compatible', key: 'sk-compatible-fixture', baseURL: 'https://gateway.fixture.test/team/v1/chat/completions/',
    model: 'fixture/text-1' }
  await alice(path, settings, 'PUT', 401)
  await alice('/auth/guest', {})
  await bob('/auth/guest', {})
  await alice(path, { provider: 'compatible' }, 'PATCH', 409)
  await alice(path, { key: 'sk-local-fixture-a' }, 'PUT')
  await alice(path, { ...settings, baseURL: 'http://gateway.fixture.test/team/v1' }, 'PUT', 400)
  await alice(path, { ...settings, baseURL: 'https://private.fixture.test/team/v1' }, 'PUT', 400)
  await alice(path, { ...settings, baseURL: 'https://gateway.fixture.test/redirect' }, 'PUT', 422)
  await alice(path, { ...settings, model: 'fixture/missing' }, 'PUT', 422)
  await alice(path, { ...settings, key: 'sk-compatible-invalid' }, 'PUT', 422)
  assert.equal((await alice('/bootstrap')).provider, 'deepseek')

  const connected = await alice(path, settings, 'PUT')
  assert.deepEqual(connected.connections, { platform: false, deepseek: true,
    compatible: { baseURL: 'https://gateway.fixture.test/team/v1', model: 'fixture/text-1', thinking: false } })
  assert.equal(connected.provider, 'compatible')
  assert.deepEqual(connected.tools, { thinking: false, search: false, attachments: 'text' })
  assert(!JSON.stringify(await alice('/bootstrap')).includes(settings.key))
  assert.equal((await bob('/bootstrap')).connections.compatible, null)
  const chat = await alice('/chats', { card: presetRoles[0].id })
  const reply = await generate(alice, chat, { content: '第三方口语练习' })
  assert(reply.some(event => event.delta === '服务商返回了一段思考。'))
  assert.equal(reply.at(-1).final.messages[1].text, '第三方回复 · 第三方口语练习')

  await alice('/chats/' + chat.id + '/generate', { id: randomUUID(), anchor: reply.at(-1).final.current,
    options: { ...options, search: true }, content: '检查工具拦截' }, 'POST', 400)
  const official = await alice(path, { provider: 'deepseek' }, 'PATCH')
  assert.equal(official.source, 'personal')
  const otherReply = await generate(alice, reply.at(-1).final, { content: '从第三方回复接着聊。' })
  assert.equal(otherReply.at(-1).final.messages.at(-1).text, '测试模型回复 a')

  assert.equal((await alice(path, { provider: 'compatible' }, 'PATCH')).provider, 'compatible')
  const removed = await alice(path + '?provider=compatible', undefined, 'DELETE')
  assert.equal(removed.connections.compatible, null)
  assert.equal(removed.source, 'personal')
  assert(!JSON.stringify(await alice('/export')).includes(settings.key))
})

test('HTTP 接入只允许配置的公网源并要求确认，内网即使配置也会拒绝', async () => {
  const alice = client('192.0.2.21')
  const config = { provider: 'compatible', key: 'sk-compatible-fixture', baseURL: 'http://gateway.fixture.test:8788/team/v1',
    model: 'fixture/text-1' }
  await alice('/auth/guest', {})
  const warning = await alice('/model-connection', config, 'PUT', 400)
  assert.match(warning.error, /请先确认/)
  await alice('/model-connection', { ...config, baseURL: 'http://gateway.fixture.test:8789/team/v1', allowPlainHttp: true }, 'PUT', 400)
  await alice('/model-connection', { ...config, baseURL: 'http://127.0.0.1:8788/team/v1', allowPlainHttp: true }, 'PUT', 400)
  await alice('/model-connection', { ...config, baseURL: 'http://private.fixture.test:8788/team/v1', allowPlainHttp: true }, 'PUT', 400)
  assert.equal((await alice('/bootstrap')).connections.compatible, null)
  const connected = await alice('/model-connection', { ...config, allowPlainHttp: true }, 'PUT')
  assert.equal(connected.connections.compatible.baseURL, config.baseURL)
  const chat = await alice('/chats', {})
  const reply = await generate(alice, chat, { content: '验证 HTTP 流式连接' })
  assert.equal(reply.at(-1).final.messages.at(-1).text, '第三方回复 · 验证 HTTP 流式连接')
})

test('HTTPS IP 网关按来源放行并保持证书校验', async () => {
  const alice = client('192.0.2.22')
  const path = '/model-connection'
  const config = { provider: 'compatible', key: 'sk-compatible-fixture',
    baseURL: 'https://93.184.216.34:8788/team/v1', model: 'fixture/text-1' }
  await alice('/auth/guest', {})
  for (const origin of ['https://127.0.0.1:8788', 'https://93.184.216.34:8789', 'https://1.1.1.1:8788', 'https://gateway.fixture.test:8788']) {
    await alice(path, { ...config, baseURL: origin + '/team/v1' }, 'PUT', 400)
  }
  await alice(path, { ...config, key: 'sk-compatible-invalid' }, 'PUT', 422)
  assert.equal((await alice('/bootstrap')).connections.compatible, null)
  const connected = await alice(path, config, 'PUT')
  assert.equal(connected.connections.compatible.baseURL, config.baseURL)
  const reply = await generate(alice, await alice('/chats', {}), { content: '验证 HTTPS IP 流式连接' })
  assert.equal(reply.at(-1).final.messages.at(-1).text, '第三方回复 · 验证 HTTPS IP 流式连接')
})

test('历史按北京时间分组并可单独置顶，保留活动时间、备份和账号隔离', async () => {
  const rows = [
    { id: 'today', updated: '2026-11-18T16:01:00Z' },
    { id: 'yesterday', updated: '2026-11-18T15:59:00Z' },
    { id: 'week', updated: '2026-11-13T12:00:00Z' },
    { id: 'month', updated: '2026-10-31T12:00:00Z' },
    { id: 'archive', updated: '2026-05-17T12:00:00Z' },
  ]
  assert.deepEqual(groupChatHistory(rows, new Date('2026-11-19T03:00:00Z')).map(([label]) => label),
    ['今天', '昨天', '7 天内', '30 天内', '2026-05'])
  const first = client(), other = client()
  await first('/auth/guest', {})
  await other('/auth/guest', {})
  const chat = await first('/chats', {})
  const oldTime = chat.updated
  const pin = { action: 'pinChat', pinned: true }
  await other('/chats/' + chat.id, pin, 'PATCH', 404)
  const pinned = await first('/chats/' + chat.id, pin, 'PATCH')
  assert(pinned.pinnedAt)
  assert.equal(pinned.updated, oldTime)
  assert.equal((await first('/chats/' + chat.id, pin, 'PATCH')).pinnedAt, pinned.pinnedAt)
  const list = await first('/chats')
  assert.equal(groupChatHistory([...list, ...rows])[0][0], '置顶')
  const backup = await first('/export?chat=' + chat.id)
  await other('/restore', { payload: JSON.stringify(backup) })
  assert.equal((await other('/chats'))[0].pinnedAt, pinned.pinnedAt)
  await first('/chats/' + chat.id, { ...pin, pinned: false }, 'PATCH')
  assert.equal((await first('/chats'))[0].pinnedAt, null)
})

test('发送公网链接自动启用官方阅读工具，普通消息和本地链接保持原配置', async () => {
  const alice = client('192.0.2.28')
  await alice('/auth/guest', {})
  await alice('/model-connection', { key: 'sk-local-fixture-a' }, 'PUT')
  let chat = await alice('/chats', {})
  const send = async content => {
    chat = (await generate(alice, chat, { content })).at(-1).final
    return chat.messages.at(-1)
  }
  const fromWeb = await send('总结 https://example.com/ 的内容。')
  assert.equal(fromWeb.options.urls, true)
  assert.match(fromWeb.text, /链接已读取/)
  assert.equal((await send('这回继续一般问答')).options.urls, false)
  assert.equal((await send('本地链接 http://127.0.0.1:1337/')).options.urls, false)
})


test('角色发现默认续开同一个故事，显式新开时隔离历史与记忆', async () => {
  const first = client(), other = client()
  await first('/auth/guest', {})
  await other('/auth/guest', {})
  const character = presetRoles.find(role => role.story && !role.intimate)
  const resume = { card: character.id, resume: true }
  const [a, b] = await Promise.all([first('/chats', resume), first('/chats', resume)])
  assert.equal(a.id, b.id)
  const original = (await generate(first, a, { content: '把旧票根夹在蓝色书里。' })).at(-1).final
  await first('/chats/' + a.id, { action: 'pin', node: original.messages[0].id, value: '记住蓝色书里的票根。' }, 'PATCH')
  const newStory = await first('/chats', { card: character.id })
  assert.notEqual(newStory.id, a.id)
  assert.equal(newStory.messages.length, 0)
  assert.equal(newStory.memories.length, 0)
  assert.equal((await first('/chats', resume)).id, a.id, '先恢复已开始的故事')
  assert.notEqual((await other('/chats', resume)).id, a.id)
})

test('旧会话重新绑定角色后，模型上下文从当前角色开始，导入原分支允许续聊', async () => {
  const alice = client()
  await alice('/auth/guest', {})
  const [a, b] = presetRoles.filter(role => role.story && !role.intimate)
  let chat = await alice('/chats', { card: a.id })
  chat = (await generate(alice, chat, { content: '我把雾河的钥匙留给温余。' })).at(-1).final
  await alice('/chats/' + chat.id, { action: 'bind', at: null, card: b.id }, 'PATCH', 409)
  chat = await alice('/chats/' + chat.id, { action: 'bind', at: chat.current, card: b.id }, 'PATCH')
  chat = (await generate(alice, chat, { content: '让我们聊一聊。' })).at(-1).final
  assert(!chat.messages.at(-1).text.includes('钥匙'))
  assert.deepEqual(storyPath(chat, chat.current, roleAt(chat)).map(message => message.id), chat.messages.slice(2).map(message => message.id))
  const archiveFile = archive([session('role-migration', '旧故事', [question(1, null, '保留旧称呼。'), answer(2, 1, '好，小满。')], 2)])
  const rows = await parseArchive(file(archiveFile))
  const imported = await alice('/imports', await importSpec(rows))
  const id = imported.added[0].id
  let previous = await alice('/chats/' + id)
  const branch = previous.current
  previous = await alice('/chats/' + id, { action: 'bind', at: branch, card: a.id }, 'PATCH')
  assert.equal(previous.current, branch)
  const continued = (await generate(alice, previous, { content: '那你还记得怎么叫我？' })).at(-1).final
  assert.match(continued.messages.at(-1).text, /小满/)
})

test('双轨历史可搜正文和角色，归档移除置顶且可恢复，记录与收藏按账号隔离', async () => {
  const alice = client(), bob = client()
  await alice('/auth/guest', {})
  await bob('/auth/guest', {})
  const character = presetRoles.find(role => role.story && !role.intimate)
  const imported = await alice('/imports/transcript', { id: randomUUID(), card: character.id,
    title: '回到书店', source: '我：留一张紫色票根。\n助手：放在门口。' })
  const id = imported.added[0].id
  const item = (await alice('/chats')).find(item => item.id === id)
  assert.equal(item.cardId, character.id)
  assert.equal(item.preview, '放在门口。')
  assert.equal(item.count, 2)
  assert.deepEqual(await alice('/chats/search', { query: '紫色票根' }), [id])
  assert.deepEqual(await alice('/chats/search', { query: character.name }), [id])
  assert.deepEqual(await bob('/chats/search', { query: '紫色票根' }), [])
  await alice('/chats/' + id, { action: 'pinChat', pinned: true }, 'PATCH')
  const archived = await alice('/chats/' + id, { action: 'archiveChat', archived: true }, 'PATCH')
  assert.equal(archived.pinnedAt, null)
  assert.equal(archived.archived, true)
  assert.equal(archived.updated, item.updated)
  assert.deepEqual(await alice('/chats/search', { query: '紫色票根' }), [])
  assert.deepEqual(await alice('/chats/search', { query: '紫色票根', archived: true }), [id])
  await alice('/chats/' + id + '/generate', { id: randomUUID(), anchor: archived.current, options, content: '继续' }, 'POST', 409)
  assert.notEqual((await alice('/chats', { card: character.id, resume: true })).id, id)
  const backup = await alice('/export?chat=' + id)
  await bob('/restore', { payload: JSON.stringify(backup) })
  assert.equal((await bob('/chats'))[0].archived, true)
  assert.equal((await alice('/chats/' + id, { action: 'archiveChat', archived: false }, 'PATCH')).archived, false)
  for (let i = 0; i < 2; i++) await alice('/role-favorites/' + character.id, { favorite: true }, 'PUT')
  assert.deepEqual(await alice('/role-favorites'), [character.id])
  assert.deepEqual(await bob('/role-favorites'), [])
  await alice('/role-favorites/' + character.id, { favorite: false }, 'PUT')
  assert.deepEqual(await alice('/role-favorites'), [])
  const intimate = presetRoles.find(role => role.intimate)
  await alice('/role-favorites/' + intimate.id, { favorite: true }, 'PUT', 403)
})

test('导入保留连续消息和末尾提问，官方 ZIP 切换原始分支后仍保留角色', async () => {
  const alice = client()
  await alice('/auth/guest', {})
  const character = presetRoles.find(role => role.story && !role.intimate)
  const input = { id: randomUUID(), json: true, card: character.id, source: JSON.stringify({ sessions: [{ title: '旧故事', messages: [
    { who: 'ai', text: '先看这家店。' }, { who: 'me', text: '钥匙在蓝盒里。' },
    { who: 'me', text: '最后一把钥匙是金色。' },
  ] }] }) }
  const result = await alice('/imports/transcript', input)
  assert.deepEqual(await alice('/imports/transcript', input), result)
  const imported = await alice('/chats/' + result.added[0].id)
  assert.deepEqual(ancestors(imported).filter(node => !node.importPlaceholder).map(node => node.text),
    ['先看这家店。', '钥匙在蓝盒里。', '最后一把钥匙是金色。'])
  const continued = (await generate(alice, imported, { content: '我们接下来去哪？' })).at(-1).final
  const context = contextFor(continued, '我们接下来去哪？', continued.messages.at(-2).id)
  assert(context.tail.some(node => node.text === '最后一把钥匙是金色。'))
  assert.equal(roleAt(continued).id, character.id)
  await alice('/imports/transcript', { id: randomUUID(), json: true, source: 'null' }, 'POST', 400)
  const rows = await parseArchive(file(archive()))
  const zipped = await alice('/imports', await importSpec([rows[0]], { card: character.id }))
  const chat = await alice('/chats/' + zipped.added[0].id)
  const branch = chat.messages.find(node => node.role === 'assistant' && !ancestors(chat).some(active => active.id === node.id))
  assert(branch)
  const switched = await alice('/chats/' + chat.id, { action: 'select', node: branch.id }, 'PATCH')
  assert.equal(roleAt(switched).id, character.id)
})

test('角色和故事封面独立保存，支持私有读取、备份恢复和移除', async () => {
  const picture = '/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAEsAAQEAAAAAAAAAAAAAAAAAAAAEAQEAAAAAAAAAAAAAAAAAAAAGEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgAEAAQAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8AlAIxx//Z'
  const alice = client(), bob = client()
  await alice('/auth/guest', {})
  await bob('/auth/guest', {})
  const profile = { name: '绘图角色', description: '图书馆里的虚构角色。' }
  await alice('/characters', { ...profile, cover: 'AAAA' }, 'POST', 400)
  const role = await alice('/characters', { ...profile, cover: picture })
  assert(role.coverVersion)
  const story = await alice('/chats', { card: role.id })
  const separate = await alice('/chats', { card: role.id })
  const rolePath = '/characters/' + role.id + '/cover'
  const storyPath = '/chats/' + story.id + '/cover'
  await bob(rolePath, undefined, 'GET', 404)
  await bob(storyPath, { cover: picture }, 'PUT', 404)
  await alice(storyPath, {}, 'PUT', 400)
  await alice(storyPath, { cover: picture }, 'PUT')
  await alice('/chats/' + separate.id + '/cover', undefined, 'GET', 404)
  assert.deepEqual(await alice(storyPath), Buffer.from(picture, 'base64'))
  assert.deepEqual(await alice(rolePath), Buffer.from(picture, 'base64'))
  const edited = await alice('/characters/' + role.id, { ...profile, name: '绘图角色修改' }, 'PATCH')
  assert.equal(edited.coverVersion, role.coverVersion)
  const backup = await alice('/export?chat=' + story.id)
  assert.deepEqual(backup.covers.map(({ kind, id }) => [kind, id]), [['role', role.id], ['story', story.id]])
  await bob('/restore', { payload: JSON.stringify(backup) })
  const [restored] = await bob('/chats')
  assert.deepEqual(await bob('/chats/' + restored.id + '/cover'), Buffer.from(picture, 'base64'))
  assert.deepEqual(await bob('/characters/' + restored.cardId + '/cover'), Buffer.from(picture, 'base64'))
  await alice(storyPath, { cover: null }, 'PUT')
  await alice(storyPath, undefined, 'GET', 404)
  assert((await alice('/characters'))[0].coverVersion)
  await alice('/characters/' + role.id, { ...profile, cover: null }, 'PATCH')
  await alice(rolePath, undefined, 'GET', 404)
})
