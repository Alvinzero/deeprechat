import assert from 'node:assert/strict'
import { test } from 'node:test'
import './fake-model.mjs'

process.env.COMPATIBLE_PUBLIC_GATEWAYS = '1'
process.env.COMPATIBLE_HTTP_ORIGINS = ''
process.env.COMPATIBLE_HTTPS_IP_ORIGINS = ''
const { compatibleBase, verifyCompatible } = await import('../server/compatible-model.mjs')
const config = { model: 'fixture/text-1', key: 'sk-compatible-fixture' }

test('通用公网接入同时支持 HTTP、HTTPS、域名、IP 和自定义端口', async () => {
  for (const baseURL of [
    'https://gateway.fixture.test/team/v1', 'https://gateway.fixture.test:7443/team/v1',
    'https://93.184.216.34:9443/team/v1', 'http://gateway.fixture.test:8080/team/v1',
    'http://93.184.216.34:8090/team/v1',
  ]) await verifyCompatible({ ...config, baseURL, allowPlainHttp: baseURL.startsWith('http:') })
  const ipv6 = 'https://[2606:4700::1111]:8443/v1'
  assert.equal(compatibleBase(ipv6 + '/chat/completions/'), ipv6)
})

test('通用公网接入仍要求 HTTP 确认、拒绝非公网地址与重定向', async () => {
  assert.throws(() => compatibleBase('http://gateway.fixture.test:8080/team/v1'), { status: 400, message: /请先确认/ })
  for (const baseURL of ['http://127.0.0.1:8080/v1', 'https://[::1]:9443/v1', 'https://10.0.0.1/v1', 'https://gateway.fixture.test:0/v1']) {
    assert.throws(() => compatibleBase(baseURL, true), { status: 400 })
  }
  for (const host of ['private.fixture.test', 'mixed.fixture.test']) {
    await assert.rejects(verifyCompatible({ ...config, baseURL: 'https://' + host + ':8443/team/v1' }),
      { status: 400, message: /必须解析到公网地址/ })
  }
  await assert.rejects(verifyCompatible({ ...config, baseURL: 'https://gateway.fixture.test:8443/redirect' }),
    { status: 422, message: /发生跳转/ })
})
