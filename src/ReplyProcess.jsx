import React, { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Atom, ChevronDown, FileText, Link, Search, X } from 'lucide-react'
import { groupReplyProcess, replyProcess } from '../shared/reply-process.mjs'
const ThoughtMarkdown = lazy(() => import('./ReplyMarkdown.jsx'))
const panelId = 'reply-sources-panel'
const compactPanel = '(max-width: 1023px)'

export function SourceIcon({ source }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [source.icon])
  return <span className="source-icon" aria-hidden="true">
    {source.icon && !failed
      ? <img src={source.icon} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      : <Link size={11} />}
  </span>
}

function SourceLink({ source }) {
  return <a className="process-link" href={source.url} title={source.title || source.url} target="_blank" rel="noreferrer">
    <span>{source.title || new URL(source.url).hostname}</span><ArrowUpRight size={13} aria-hidden="true" />
  </a>
}

function ToolStep({ group, streaming, thinking, active, onSources }) {
  const { action, calls } = group
  const sources = [...new Map(calls.flatMap(call => call.links).map(link => [link.url, link])).values()]
  const pending = streaming && calls.some(call => call.state === 'pending')
  const failed = calls.every(call => call.state !== 'done')
  const search = action === 'search'
  const find = action === 'find_in_page'
  const reading = action === 'read_link'
  const Icon = search || find ? Search : reading ? Link : FileText
  let label
  if (search) {
    label = sources.length ? (thinking ? '搜索到 ' : '已阅读 ') + sources.length + ' 个网页'
      : pending ? '正在搜索' : failed ? '搜索未返回结果' : '未搜到相关网页'
  } else if (find) {
    label = '查找关键词'
  } else {
    label = sources.length ? (reading ? '已阅读 ' : '浏览 ') + sources.length + ' 个页面'
      : pending ? (reading ? '正在阅读链接' : '正在浏览网页') : '未能读取网页'
  }
  const queries = search && pending ? calls.flatMap(call => call.queries ?? []) : []
  return <li className={'process-tool' + (search ? ' process-search' : '') + (find ? ' process-find' : '')}>
    <Icon className="process-icon" size={15} aria-hidden="true" />
    {search && sources.length > 0 ? <button type="button" className="process-search-toggle" aria-controls={active ? panelId : undefined} aria-expanded={active}
      onClick={() => onSources({ title: '搜索结果', sources })}>
      <span>{label}</span>
      <span className="process-site-icons" aria-hidden="true">
        {sources.slice(0, 4).map(source => <SourceIcon source={source} key={source.url} />)}
      </span>
    </button> : <span className="process-tool-label">{label}</span>}
    {queries.length > 0 && <span className="process-query" title={queries.join(' · ')}>{queries.join(' · ')}</span>}
    {find && calls.filter(call => call.pattern).map(call => <span key={call.id}
      className={'process-term' + (call.state === 'failed' ? ' process-term-failed' : '')}>{call.pattern}</span>)}
    {!search && !find && sources.slice(0, 5).map(source => <SourceLink key={source.url} source={source} />)}
    {!search && !find && sources.length > 5 && <button type="button" className="process-link-toggle" aria-controls={active ? panelId : undefined} aria-expanded={active}
      onClick={() => onSources({ title: reading ? '已阅读页面' : '浏览的页面', sources })}>查看全部</button>}
  </li>
}

export function ReplyProcess({ message, live, activeSource, onSources }) {
  const streaming = message.status === 'generating'
  const process = useMemo(() => groupReplyProcess(replyProcess(message)), [message])
  const [open, setOpen] = useState(true)
  const contents = useId()
  if (message.status === 'refused') return null
  const hasThought = process.some(entry => entry.kind === 'thinking')
  const wantsThinking = live && message.options?.thinking
  const thinking = hasThought || wantsThinking
  const active = streaming && !message.text
  const last = process.at(-1)
  const toolActive = active && last?.calls?.some(call => call.state === 'pending')
  const legacySteps = process.some(entry => entry.kind !== 'thinking') ? [] : message.searchSteps ?? []
  const finished = ['done', 'length'].includes(message.status)
  const missingThought = finished && wantsThinking && !hasThought
  const missingSearch = finished && message.options?.search
    && !process.some(entry => entry.kind === 'search') && !legacySteps.length
  if (!process.length && !legacySteps.length && !missingSearch && !missingThought && !(wantsThinking && active)) return null
  const title = active ? toolActive
    ? last.action === 'search' ? '正在搜索…' : last.action === 'read_link' ? '正在阅读链接…' : '正在浏览网页…'
    : '正在思考…'
    : message.status === 'stopped' && !message.text ? '已停止思考'
      : hasThought && message.thinkingMs !== undefined
        ? '已思考（用时 ' + Math.max(1, Math.round(message.thinkingMs / 1000)) + ' 秒）'
        : hasThought ? '已思考' : '思考过程'
  return <div className="reply-process">
    {thinking && <div className="process-heading">
      <button type="button" className={'process-title' + (active ? ' process-active' : '')}
        aria-expanded={open} aria-controls={contents} onClick={() => setOpen(value => !value)}>
        <Atom size={16} aria-hidden="true" /><span>{title}</span><ChevronDown className="process-chevron" size={14} aria-hidden="true" />
      </button>
    </div>}
    <ul className="process-list" id={contents} hidden={thinking && !open}>
      {process.map((entry, i) => entry.kind === 'thinking'
        ? <li className={'process-thinking' + (active && entry === last ? ' process-thinking-active' : '')} key={'thinking-' + i}>
          <Suspense fallback={<p>{entry.text}</p>}><ThoughtMarkdown text={entry.text} thinking /></Suspense>
        </li>
        : <ToolStep key={entry.id} group={entry} streaming={streaming} thinking={thinking}
          active={activeSource === message.id + ':' + entry.id}
          onSources={selection => onSources({ ...selection, key: message.id + ':' + entry.id })} />)}
      {legacySteps.map((label, i) => <li key={'legacy-' + i}>{label}</li>)}
      {missingThought && <li>本轮未返回思考内容。</li>}
      {missingSearch && <li>本轮未发起联网搜索。</li>}
    </ul>
  </div>
}

export function SourcePanel({ title, sources, close }) {
  const panel = useRef(null)
  const [compact, setCompact] = useState(() => matchMedia(compactPanel).matches)
  const label = useId()
  const closeRef = useRef(close)
  closeRef.current = close
  useEffect(() => {
    const previous = document.activeElement
    const media = matchMedia(compactPanel)
    const resize = event => setCompact(event.matches)
    const escape = event => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) closeRef.current()
    }
    media.addEventListener('change', resize)
    document.addEventListener('keydown', escape)
    return () => {
      media.removeEventListener('change', resize)
      document.removeEventListener('keydown', escape)
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
  useEffect(() => {
    if (!compact) return
    const dialog = panel.current
    dialog.showModal()
    return () => dialog.close()
  }, [compact])
  const content = <div className="source-panel-inner">
      <header><h2 id={label}>{title}<span>{sources.length}</span></h2>
        <button type="button" className="icon-button" aria-label="关闭来源" onClick={close}><X size={16} /></button>
      </header>
      <ul>{sources.map(source => <li key={source.url}>
        <a href={source.url} target="_blank" rel="noreferrer">
          <small>{source.number && <span className="source-number">{source.number}</span>}<SourceIcon source={source} />{source.site || new URL(source.url).hostname}</small>
          <strong>{source.title || new URL(source.url).hostname}<ArrowUpRight size={14} aria-hidden="true" /></strong>
          {source.snippet && <p>{source.snippet}</p>}
        </a>
      </li>)}</ul>
    </div>
  return compact
    ? <dialog ref={panel} id={panelId} className="source-panel source-panel-mobile" aria-labelledby={label}
      onCancel={event => { event.preventDefault(); close() }}>{content}</dialog>
    : <aside id={panelId} className="source-panel" aria-labelledby={label}>{content}</aside>
}
