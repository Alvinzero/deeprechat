import React, { useEffect, useRef, useState } from 'react'
import { ArrowRight, CircleHelp, LogIn, LogOut, Settings2, Smartphone, UserRound } from 'lucide-react'
import { walletDisplay } from './wallet-display.mjs'

export default function AccountDock({ ready, account, wallet, refreshWallet, openSettings, openMobile, logout, openAdmin }) {
  const [panel, setPanel] = useState(null)
  const area = useRef(null)
  const quotaButton = useRef(null)
  const accountButton = useRef(null)
  const name = account?.username || account?.email
  const initials = name && Array.from(name.split('@')[0]).slice(0, 2).join('').toLocaleUpperCase()
  const balance = name && wallet ? walletDisplay(wallet) : null
  const quotaLabel = balance ? '剩余 ' + balance.remainingText + ' Token（' + balance.percentText + '）' : '查看我的额度'

  useEffect(() => {
    if (!panel) return
    const dismiss = event => {
      if (!area.current?.contains(event.target)) setPanel(null)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [panel])

  function toggle(next) {
    if (panel !== next && next === 'quota' && name) refreshWallet()
    setPanel(panel === next ? null : next)
  }
  function close() {
    const trigger = panel === 'quota' ? quotaButton : accountButton
    setPanel(null)
    trigger.current?.focus()
  }
  function pick(action) {
    close()
    action()
  }

  return <div className="account-dock" role="group" aria-label="额度与账户" ref={area}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setPanel(null) }}
    onKeyDown={event => {
      if (event.key === 'Escape' && panel) { event.stopPropagation(); close() }
    }}>
    <div className="dock-item">
      <button ref={quotaButton} type="button" className="dock-button" aria-label="查看我的额度"
        aria-description={quotaLabel} title={quotaLabel} aria-expanded={panel === 'quota'} aria-controls="quota-summary"
        onClick={() => toggle('quota')}>
        <span aria-hidden="true" className={'quota-ring' + (balance ? '' : ' quota-ring-unknown')}
          style={balance ? { '--remaining': balance.percent + '%' } : undefined} />
      </button>
      <section className="dock-popover quota-popover" id="quota-summary" aria-label="我的额度" hidden={panel !== 'quota'}>
        <h2>本站额度<span>Token</span></h2>
        {balance ? <dl>
          <div><dt>剩余比例</dt><dd>{balance.percentText}</dd></div>
          <div><dt>剩余额度</dt><dd>{balance.remainingText}</dd></div>
          <div><dt>已用额度</dt><dd>{balance.spentText}</dd></div>
        </dl> : <p>{!ready ? '正在读取账户信息…' : name ? '暂未取得额度数据。' : '首次登录可领取 1,000 万 Token，同一账号和浏览器各限一次。'}</p>}
        <button type="button" className="quota-action" disabled={!ready} onClick={() => pick(() => openSettings('account'))}>
          {name ? '管理用量' : '登录或注册'}<ArrowRight size={15} />
        </button>
      </section>
    </div>
    <div className="dock-item">
      <button ref={accountButton} type="button" className="dock-button" aria-label="我的账户" title="我的账户"
        aria-expanded={panel === 'account'} aria-controls="account-actions" onClick={() => toggle('account')}>
        <span className={'dock-avatar' + (name ? '' : ' guest-avatar')} aria-hidden="true">{initials || <UserRound size={16} />}</span>
      </button>
      <div id="account-actions" className="dock-popover account-popover" aria-label="账户操作" role="group" hidden={panel !== 'account'}>
        <p className="dock-account-name">{name || '我的账户'}</p>
        {!name && <button type="button" onClick={() => pick(() => openSettings('account'))}><LogIn size={16} />登录或注册</button>}
        {openAdmin && <button type="button" onClick={() => pick(openAdmin)}><UserRound size={16} />用户管理</button>}
        <button type="button" onClick={() => pick(openMobile)}><Smartphone size={16} />手机端使用</button>
        <button type="button" onClick={() => pick(() => openSettings('display'))}><Settings2 size={16} />系统设置</button>
        <button type="button" onClick={() => pick(() => openSettings('help'))}><CircleHelp size={16} />帮助与反馈</button>
        {account && <button type="button" onClick={() => pick(logout)}><LogOut size={16} />{name ? '退出登录' : '退出试用'}</button>}
      </div>
    </div>
  </div>
}
