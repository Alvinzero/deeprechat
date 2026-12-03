import React, { useEffect, useMemo, useState } from 'react'
import { Archive, ArrowDownToLine, ArrowUpDown, ChevronDown, Ellipsis, History, MessageSquare, Pin, Search } from 'lucide-react'
import { api } from './api.mjs'
import { IconButton } from './Chat.jsx'
import { HistoryActions } from './ChatHistory.jsx'
import { Dialog } from './Pages.jsx'
import { RolePicture } from './RoleImages.jsx'

const tabs = [['all', '全部对话'], ['general', 'AI 对话'], ['role', '角色故事'], ['archived', '归档箱']]
const date = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric', day: 'numeric' })

function HistoryItem({ item, role, open, rename, pin, archive, remove }) {
  const [anchor, setAnchor] = useState(null)
  const close = (focus = false) => {
    if (focus) anchor?.focus({ preventScroll: true })
    setAnchor(null)
  }
  return <article className="library-row">
    <button type="button" className="library-open" aria-label={'打开对话 ' + item.title} onClick={() => open(item)}>
      {role ? <RolePicture role={role} className="library-symbol role" /> :
        <span className="library-symbol" aria-hidden="true"><MessageSquare size={18} /></span>}
      <span className="library-text">
        <strong title={item.title}>{item.pinnedAt && <Pin size={13} aria-label="已置顶" />}{item.title}</strong>
        <span className="library-preview">{item.preview || '暂无消息'}</span>
        <small>{item.persona || 'AI 对话'} · {item.count} 条消息{item.imported ? ' · 已导入' : ''}</small>
      </span>
    </button>
    <div className="library-row-tail">
      <time dateTime={item.updated}>{date.format(new Date(item.updated))}</time>
      <IconButton icon={Ellipsis} label={item.title + '的更多操作'} aria-expanded={!!anchor}
        onClick={event => anchor ? close() : setAnchor(event.currentTarget)} />
      {anchor && <HistoryActions anchor={anchor} chat={item} onRename={rename} onPin={pin} onArchive={archive} onDelete={remove} close={close} />}
    </div>
  </article>
}

export default function HistoryCenter({ chats, cards, tab, setTab, searchFirst, ready, canExport, open, importHistory, saveTitle, pin, archive, remove }) {
  const [query, setQuery] = useState('')
  const [oldFirst, setOldFirst] = useState(false)
  const [search, setSearch] = useState(null)
  const [collapsed, setCollapsed] = useState({})
  const [editing, setEditing] = useState(null)
  const [title, setTitle] = useState('')
  const [saving, setSaving] = useState(false)
  const needle = query.trim()
  const archived = tab === 'archived'
  useEffect(() => {
    if (!needle || !ready) return
    const control = new AbortController()
    const timer = setTimeout(() => {
      api('/chats/search', { method: 'POST', body: { query: needle, archived }, signal: control.signal })
        .then(ids => { if (!control.signal.aborted) setSearch({ needle, archived, ids: new Set(ids) }) })
        .catch(error => { if (!control.signal.aborted) setSearch({ needle, archived, error: error.message }) })
    }, 220)
    return () => { clearTimeout(timer); control.abort() }
  }, [needle, archived, ready, chats])

  const currentSearch = search?.needle === needle && search?.archived === archived ? search : null
  const rows = useMemo(() => chats.filter(item => item.archived === archived &&
    (tab !== 'role' || item.cardId) && (tab !== 'general' || !item.cardId) &&
    (!needle || currentSearch?.ids?.has(item.id)))
    .toSorted((a, b) => Number(!!b.pinnedAt) - Number(!!a.pinnedAt) ||
      (oldFirst ? a.updated.localeCompare(b.updated) : b.updated.localeCompare(a.updated))),
  [chats, archived, tab, needle, currentSearch, oldFirst])
  const pinned = tab === 'all' ? rows.filter(item => item.pinnedAt) : []
  const visible = tab === 'all' ? rows.filter(item => !item.pinnedAt) : rows
  const general = visible.filter(item => !item.cardId)
  const roles = new Map()
  for (const item of visible.filter(item => item.cardId)) {
    if (!roles.has(item.cardId)) roles.set(item.cardId, [])
    roles.get(item.cardId).push(item)
  }
  const cardById = useMemo(() => new Map(cards.map(card => [card.id, card])), [cards])
  const roleFor = item => {
    if (!item.cardId) return
    const card = cardById.get(item.cardId)
    return { id: item.cardId, name: item.persona || card?.name, color: card?.color, coverVersion: card?.coverVersion }
  }
  const renderRow = item => <HistoryItem key={item.id} item={item} role={roleFor(item)} open={open} pin={pin} archive={archive} remove={remove}
    rename={target => { setEditing(target); setTitle(target.title.slice(0, 120)) }} />

  return <section className="page history-library">
    <header className="library-header">
      <div><h1>历史中心</h1><p>AI 对话按时间排列，角色故事按角色整理。</p></div>
      <div className="library-header-actions">
        {canExport && <a href="/api/export" className="button" download><ArrowDownToLine size={16} />导出全部</a>}
        <button type="button" className="button primary" onClick={importHistory}>导入旧对话</button>
      </div>
    </header>
    <div className="library-toolbar">
      <label className="role-search library-search"><Search size={16} aria-hidden="true" />
        <input autoFocus={searchFirst} type="search" maxLength={180} value={query} onChange={event => setQuery(event.target.value)}
          placeholder="搜标题、角色名、聊天内容" aria-label="搜索历史记录" /></label>
      <div className="library-filters">
        <div className="library-tabs" role="group" aria-label="历史类型">{tabs.map(([value, label]) =>
          <button type="button" key={value} aria-pressed={tab === value} onClick={() => setTab(value)}>{label}</button>)}</div>
        <span className="library-summary" aria-live="polite">
          {!ready ? '正在读取历史…' : needle && !currentSearch ? '正在搜索…' : `共 ${rows.length} 段对话`}
        </span>
        <button type="button" className="text-button library-sort" onClick={() => setOldFirst(!oldFirst)}><ArrowUpDown size={15} />{oldFirst ? '最早更新' : '最近更新'}</button>
      </div>
    </div>
    {currentSearch?.error && <p className="inline-error" role="alert">{currentSearch.error}</p>}
    {ready && !rows.length && (!needle || currentSearch?.ids) && <div className="library-empty">
      <span aria-hidden="true">{needle ? <Search size={22} /> : archived ? <Archive size={22} /> : <History size={22} />}</span>
      <h2>{needle ? '没有匹配的记录' : archived ? '归档箱是空的' : '这里还没有对话'}</h2>
      {needle && <button type="button" className="text-button" onClick={() => setQuery('')}>清空搜索</button>}
    </div>}
    {pinned.length > 0 && <section className="library-section"><h2>置顶对话</h2><div className="library-list library-pinned">{pinned.map(renderRow)}</div></section>}
    {archived ? rows.length > 0 && <section className="library-section"><h2>已归档对话</h2><div className="library-list">{rows.map(renderRow)}</div></section> : <>
      {general.length > 0 && <section className="library-section"><h2>AI 对话</h2><div className="library-list">{general.map(renderRow)}</div></section>}
      {roles.size > 0 && <section className="library-section"><h2>角色故事</h2>{[...roles].map(([roleId, items]) =>
        <div className="library-list library-role-group" key={roleId}>
          <button className="library-role-toggle" type="button" aria-expanded={!collapsed[roleId]}
            onClick={() => setCollapsed(previous => ({ ...previous, [roleId]: !previous[roleId] }))}>
            <RolePicture role={roleFor(items[0])} className="library-symbol role" />
            <strong>{items[0].persona || '角色'}</strong><small>{items.length} 段故事</small><ChevronDown className="library-disclosure" size={17} aria-hidden="true" />
          </button>
          {!collapsed[roleId] && items.map(renderRow)}
        </div>)}</section>}
    </>}
    {editing && <Dialog title="重命名对话" close={() => { if (!saving) setEditing(null) }}>
      <form className="stack" onSubmit={async event => {
        event.preventDefault()
        if (!title.trim() || saving) return
        setSaving(true)
        try { if (await saveTitle(editing, title)) setEditing(null) }
        finally { setSaving(false) }
      }}>
        <label>对话标题<input autoFocus maxLength={120} value={title} onChange={event => setTitle(event.target.value)} /></label>
        <div className="actions"><button className="button primary" disabled={saving || !title.trim()}>保存</button></div>
      </form>
    </Dialog>}
  </section>
}
