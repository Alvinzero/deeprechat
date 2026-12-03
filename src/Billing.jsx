import React, { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, RefreshCw, Search } from 'lucide-react'
import { api } from './api.mjs'
import { walletDisplay } from './wallet-display.mjs'

const format = (value) => Number(value).toLocaleString('zh-CN')
const money = (fen) => '¥' + (fen / 100).toFixed(2)
const clock = (value) =>
  new Date(value).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
const today = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
const typeName = { device: '设备赠额', recharge: '充值到账', usage: '模型消费' }

function QuotaMeter({ wallet }) {
  if (!wallet) return null
  const { remainingText, spentText } = walletDisplay(wallet)
  const percent = wallet.credited ? (wallet.spent / wallet.credited) * 100 : 0
  return (
    <div className="quota-meter">
      <div className="quota-caption"><strong>剩余可用额度</strong><span>Token</span></div>
      <div className="quota-number">{remainingText}</div>
      <progress aria-label="额度已使用比例" max={Math.max(wallet.credited, 1)} value={wallet.spent} />
      <div className="quota-caption">
        <span>已用 {spentText} / {format(wallet.credited)}</span>
        <span>{percent > 0 && percent < 0.01 ? '< 0.01' : Number(percent.toFixed(2))}%</span>
      </div>
    </div>
  )
}

function Pages({ page, more, change }) {
  if (page === 1 && !more) return null
  return (
    <nav className="bill-pages" aria-label="分页">
      <button className="button small" disabled={page === 1} onClick={() => change(page - 1)}>
        <ArrowLeft size={15} />
        上一页
      </button>
      <span>第 {page} 页</span>
      <button className="button small" disabled={!more} onClick={() => change(page + 1)}>
        下一页
        <ArrowRight size={15} />
      </button>
    </nav>
  )
}

function useReport(path, version = 0) {
  const [data, setData] = useState(null),
    [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    setData(null)
    setError('')
    api(path, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setData(result)
      })
      .catch((problem) => {
        if (!controller.signal.aborted) setError(problem.message)
      })
    return () => controller.abort()
  }, [path, version])
  return { data, error }
}

function Ledger({ data, personal = false }) {
  return (
    <div className="bill-table-scroll">
      <table className="bill-table">
        <thead>
          <tr>
            <th>时间</th>
            {!personal && <th>用户</th>}
            <th>项目</th>
            <th>额度变动</th>
            <th>实收金额</th>
          </tr>
        </thead>
        <tbody>
          {data.rows.map((row) => (
            <tr key={row.kind + row.id}>
              <td>{clock(row.time)}</td>
              {!personal && <td>{row.name}</td>}
              <td>
                {typeName[row.kind]}
                {row.reference && <small>{row.reference}</small>}
              </td>
              <td className={row.tokens > 0 ? 'bill-in' : ''}>
                {row.tokens > 0 ? '+' : ''}
                {format(row.tokens)}
              </td>
              <td>{row.amountFen ? money(row.amountFen) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function MyWallet({ wallet, bootstrap }) {
  const [page, setPage] = useState(1),
    [version, setVersion] = useState(0)
  const { data, error } = useReport('/wallet/movements?page=' + page, version)
  return (
    <section className="my-wallet">
      <QuotaMeter wallet={wallet} />
      <p className="muted small-text">
        {wallet?.credited ? '赠额和充值都存入当前账号。' : '同一账号和浏览器各限领取一次，已领过的设备无法再次领取。'}
        {bootstrap.source === 'personal'
          ? ' 当前使用个人密钥，本站额度不扣减。'
          : bootstrap.mode === 'demo'
            ? ' 当前为演示模式，不消耗额度。'
            : ' 每次按模型返回的输入和输出 Token 扣减。'}
      </p>
      <h3>额度明细</h3>
      {error ? (
        <p role="alert">
          {error}{' '}
          <button className="text-button" onClick={() => setVersion((v) => v + 1)}>
            重试
          </button>
        </p>
      ) : !data ? (
        <p role="status">正在读取…</p>
      ) : data.rows.length ? (
        <>
          <Ledger data={data} personal />
          <Pages page={page} more={data.more} change={setPage} />
        </>
      ) : (
        <p className="muted">还没有额度变动记录。</p>
      )}
    </section>
  )
}

export function Management() {
  const [tab, setTab] = useState('users'),
    [day, setDay] = useState(today),
    [query, setQuery] = useState(''),
    [page, setPage] = useState(1)
  const [version, setVersion] = useState(0),
    [target, setTarget] = useState(null),
    [notice, setNotice] = useState('')
  const { data, error } = useReport('/admin/' + tab + '?' + new URLSearchParams({ day, search: query, page }), version)
  const select = (value) => {
    setTab(value)
    setPage(1)
    setTarget(null)
  }
  return (
    <section className="billing-admin">
      <header>
        <h1>用户管理</h1>
        <button className="button small" aria-label="刷新数据" onClick={() => setVersion((v) => v + 1)}>
          <RefreshCw size={15} />
          刷新
        </button>
      </header>
      <div className="bill-tabs" aria-label="管理栏目">
        {[
          ['users', '每日使用'],
          ['movements', '充值与消费'],
        ].map(([key, title]) => (
          <button key={key} aria-pressed={tab === key} onClick={() => select(key)}>
            {title}
          </button>
        ))}
      </div>
      <div className="bill-filters">
        <label>
          统计日期（北京时间）
          <input
            type="date"
            required
            value={day}
            onChange={(e) => {
              if (e.target.value) {
                setDay(e.target.value)
                setPage(1)
              }
            }}
          />
        </label>
        <label>
          查找用户
          <span>
            <Search size={15} />
            <input
              type="search"
              placeholder="用户名或邮箱"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setPage(1)
              }}
            />
          </span>
        </label>
      </div>
      {notice && (
        <p className="bill-note" role="status">
          {notice}
        </p>
      )}
      {target && (
        <Recharge
          key={target.id}
          user={target}
          close={() => setTarget(null)}
          saved={() => {
            setTarget(null)
            setVersion((v) => v + 1)
            setNotice('充值已到账，可在充值与消费中核对。')
          }}
        />
      )}
      {error ? (
        <p className="inline-error" role="alert">
          {error}
        </p>
      ) : !data ? (
        <p role="status">正在读取…</p>
      ) : !data.rows.length ? (
        <p className="bill-empty">
          {tab === 'users' ? '没有找到符合条件的注册用户。' : '这一天没有符合条件的收支记录。'}
        </p>
      ) : tab === 'movements' ? (
        <Ledger data={data} />
      ) : (
        <div className="bill-table-scroll">
          <table className="bill-table">
            <thead>
              <tr>
                <th>用户</th>
                <th>请求次数</th>
                <th>模型用量</th>
                <th>本站扣额</th>
                <th>实收充值</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((user) => (
                <tr key={user.id}>
                  <td>{user.name}</td>
                  <td>{format(user.calls)}</td>
                  <td>{format(user.tokens)}</td>
                  <td>{format(user.spent)}</td>
                  <td>{money(user.amountFen)}</td>
                  <td>
                    <button
                      className="text-button"
                      onClick={() => {
                        setTarget(user)
                        setNotice('')
                      }}
                    >
                      登记充值
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pages page={page} more={data.more} change={setPage} />}
      <p className="muted small-text">
        {tab === 'users'
          ? '请求次数含演示和个人密钥调用。模型用量取自服务商返回的 Token，本站扣额只计本站线路。'
          : '充值金额为已收款的人民币金额，赠额与消费按 Token 记录。'}
      </p>
    </section>
  )
}

function Recharge({ user, close, saved }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  async function submit(e) {
    e.preventDefault()
    if (busy) return
    const form = new FormData(e.currentTarget)
    setBusy(true)
    setError('')
    try {
      await api('/admin/recharges', {
        method: 'POST',
        body: {
          owner: user.id,
          reference: form.get('reference').trim(),
          tokens: Number(form.get('tokens')),
          amountFen: Math.round(Number(form.get('amount')) * 100),
        },
      })
      saved()
    } catch (problem) {
      setError(problem.message)
      setBusy(false)
    }
  }
  return (
    <form className="bill-recharge" onSubmit={submit}>
      <h3>为 {user.name} 登记已收款充值</h3>
      <label>
        收款单号
        <input name="reference" required maxLength={100} />
      </label>
      <label>
        实收金额（元）
        <input name="amount" required type="number" step=".01" min=".01" max="1000000" />
      </label>
      <label>
        到账 Token
        <input name="tokens" required type="number" step="1" min="1" max="1000000000" />
      </label>
      {error && (
        <p role="alert" className="inline-error">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" className="button small" disabled={busy} onClick={close}>
          取消
        </button>
        <button className="button primary small" disabled={busy}>
          确认入账
        </button>
      </div>
    </form>
  )
}
