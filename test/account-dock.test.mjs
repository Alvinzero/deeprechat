import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { walletDisplay } from '../src/wallet-display.mjs'

test('余额环按剩余而非消费绘制，接近满额和用尽时保留区别', () => {
  for (const [credited, spent, label] of [
    [0, 0, '0%'], [100, 0, '100%'], [100, 40, '60%'], [100, 100, '0%'],
    [10_000_000, 464, '>99%'], [10_000_000, 9_999_999, '<1%'],
  ]) {
    const balance = walletDisplay({ credited, spent, held: credited - spent })
    assert.equal(balance.percentText, label)
    assert.equal(balance.remainingText, (credited - spent).toLocaleString('zh-CN'))
    assert.equal(balance.percent, credited ? (credited - spent) / credited * 100 : 0)
  }
})

test('同一账户区先显示额度入口再显示头像，每项有独立详情，游客不展示账户余额', async () => {
  const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false }, appType: 'custom' })
  try {
    const { default: AccountDock } = await vite.ssrLoadModule('/src/AccountDock.jsx')
    const dock = (props) => renderToStaticMarkup(createElement(AccountDock, { ready: true, ...props }))
    const member = dock({ account: { username: 'tina' }, wallet: { credited: 1000, spent: 250 } })
    assert.match(member, /aria-label="额度与账户"/)
    assert.match(member, /aria-label="查看我的额度".*aria-controls="quota-summary".*aria-label="我的账户".*aria-controls="account-actions"/s)
    assert.match(member, /--remaining:75%/)
    assert.match(member, />TI</)
    assert.match(member, />750</)
    assert.match(member, /管理用量/)
    const guest = dock({ account: { id: 'guest' }, wallet: { credited: 0, spent: 0 } })
    assert.match(guest, /登录或注册/)
    assert.match(guest, /quota-ring-unknown/)
    assert.doesNotMatch(guest, /<dd>|--remaining:/)
  } finally {
    await vite.close()
  }
})
