import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Archive, Heart, MessageSquare, Ellipsis, FileArchive, Link, Pencil, Pin, PinOff, RotateCcw, Trash2 } from 'lucide-react'
import { IconButton } from './Chat.jsx'

export function HistoryActions({ anchor, chat, onRename, onPin, onCopy, onArchive, onDelete, close }) {
  const panel = useRef(null)
  const [position, setPosition] = useState(null)

  useEffect(() => {
    const move = event => {
      if (event?.target instanceof Node && panel.current?.contains(event.target)) return
      const rect = anchor.getBoundingClientRect()
      if (!anchor.isConnected || rect.bottom < 0 || rect.top > innerHeight) {
        close(false)
        return
      }
      const height = panel.current?.offsetHeight ?? 0
      const top = rect.bottom + height + 12 <= innerHeight ? rect.bottom + 4 : Math.max(8, rect.top - height - 4)
      const left = Math.max(8, Math.min(rect.right - 164, innerWidth - 172))
      setPosition({ left, top })
    }
    move()
    panel.current?.querySelector('button')?.focus({ preventScroll: true })
    const dismiss = event => {
      if (!panel.current?.contains(event.target) && !anchor.contains(event.target)) close(false)
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('scroll', move, true)
    window.addEventListener('resize', move)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('scroll', move, true)
      window.removeEventListener('resize', move)
    }
  }, [anchor])

  const pick = (action, focus = true) => {
    close(focus)
    action(chat)
  }
  const PinIcon = chat.pinnedAt ? PinOff : Pin
  const ArchiveIcon = chat.archived ? RotateCcw : Archive
  return createPortal(<div className="popover history-popover" ref={panel} role="group" aria-label="对话操作"
    onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close(false) }}
    onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); close(true) }
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault()
        const buttons = Array.from(panel.current.querySelectorAll('button'))
        const step = event.key === 'ArrowDown' ? 1 : -1
        buttons[(buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length].focus()
      }
    }}
    style={position ?? { top: 0, opacity: 0 }}>
    <button type="button" onClick={() => pick(onRename, false)}><Pencil size={15} />重命名</button>
    {!chat.archived && <button type="button" onClick={() => pick(onPin)}><PinIcon size={15} />{chat.pinnedAt ? '取消置顶' : '置顶'}</button>}
    {onCopy && <button type="button" onClick={() => pick(onCopy)}><Link size={15} />复制对话链接</button>}
    <button type="button" onClick={() => pick(onArchive)}><ArchiveIcon size={15} />{chat.archived ? '恢复对话' : '归档'}</button>
    <button type="button" className="danger" onClick={() => pick(onDelete, false)}><Trash2 size={15} />删除</button>
  </div>, document.body)
}

export default function ChatHistory({ chats, activeId, onOpen, onRename, onPin, onCopy, onArchive, onDelete, onBrowse }) {
  const [menu, setMenu] = useState(null)
  const [editing, setEditing] = useState(null)
  const [title, setTitle] = useState('')
  const [saving, setSaving] = useState(false)
  const editor = useRef(null)
  const recent = chats.filter(chat => !chat.archived).slice(0, 4)

  useEffect(() => {
    if (editing) { editor.current?.focus(); editor.current?.select() }
  }, [editing])

  const close = (focus = false) => {
    if (focus) menu?.anchor.focus({ preventScroll: true })
    setMenu(null)
  }

  const save = async (event, chat) => {
    event.preventDefault()
    const value = title.trim()
    if (saving || !value) return
    if (value === chat.title) { setEditing(null); return }
    setSaving(true)
    try {
      if (await onRename(chat, value)) setEditing(null)
    } finally {
      setSaving(false)
    }
  }

  return <nav className="side-history" aria-label="对话记录">
    <section className="history-group">
      <div className="side-history-heading"><h2>对话记录</h2><button type="button" className="text-button" onClick={onBrowse}>查看全部</button></div>
      {recent.length === 0 && <p className="side-history-empty">还没有对话记录</p>}
      <ul>{recent.map(chat => <li className={'history-row' + (activeId === chat.id ? ' active' : '') +
          (menu?.id === chat.id ? ' menu-open' : '')} key={chat.id}>
        {editing === chat.id ? <form onSubmit={event => save(event, chat)}>
          <input ref={editor} aria-label="重命名对话" value={title} maxLength={120} readOnly={saving}
            onChange={event => setTitle(event.target.value)}
            onBlur={event => { if (!event.currentTarget.form?.contains(event.relatedTarget) && !saving) setEditing(null) }}
            onKeyDown={event => { if (event.key === 'Escape' && !saving) { event.preventDefault(); setEditing(null) } }} />
        </form> : <>
          <a href={'#chat/' + chat.id} aria-current={activeId === chat.id ? 'page' : undefined} title={chat.title} onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            close()
            onOpen(chat.id)
          }}>
            {chat.cardId ? <Heart size={13} aria-hidden="true" /> : chat.imported ? <FileArchive size={13} aria-hidden="true" /> : <MessageSquare size={13} aria-hidden="true" />}<span>{chat.title}</span>
          </a>
          <IconButton icon={Ellipsis} className="icon-button history-more" label={chat.title + '的更多操作'}
            aria-expanded={menu?.id === chat.id} onClick={event => {
              if (menu?.id === chat.id) close()
              else setMenu({ id: chat.id, anchor: event.currentTarget })
            }} />
          {menu?.id === chat.id && <HistoryActions anchor={menu.anchor} chat={chat} close={close}
            onRename={() => { setTitle(chat.title); setEditing(chat.id) }}
            onPin={onPin} onCopy={onCopy} onArchive={onArchive} onDelete={onDelete} />}
        </>}
      </li>)}</ul>
    </section>
  </nav>
}
