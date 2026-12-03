import React, { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { ArrowUp, Atom, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Ellipsis, FileText, Globe, LoaderCircle, Mic, Paperclip, Pencil, RotateCcw, Square, X } from 'lucide-react'
import brandIcon from './assets/deeprechat-orbit.png'
import { acceptsAttachment, attachmentAccept, attachmentModeHelp, attachmentSpec, selectAttachments } from '../shared/attachment-formats.mjs'
import { ancestors } from '../shared/conversation.mjs'
import { RolePicture } from './RoleImages.jsx'
import { answerSources } from '../shared/reply-process.mjs'
import { ReplyProcess, SourceIcon } from './ReplyProcess.jsx'
import { Speak, VoiceInput } from './Voice.jsx'

const ReplyMarkdown = lazy(() => import('./ReplyMarkdown.jsx'))

export const blankOptions = { thinking: false, search: false, urls: false }
export const IconButton = ({ icon: Icon, label, children, ...props }) =>
  <button type="button" className="icon-button" title={label} aria-label={label} {...props}><Icon size={16} />{children}</button>

function ComposerFile({ item, remove, disabled, onLayout }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    if (!item.image || !item.file) return
    const local = URL.createObjectURL(item.file)
    setUrl(local)
    return () => URL.revokeObjectURL(local)
  }, [item.image, item.file])
  const [imageFailed, setImageFailed] = useState(false)
  const image = item.image && !imageFailed && (item.reuse ? '/api/files/' + item.id : url)
  const spec = attachmentSpec(item.name)
  const ext = spec?.ext.toUpperCase() ?? '文件'
  const size = item.size
  const bytes = size < 1024 ? size + 'B'
    : size < 1024 * 1024 ? (size / 1024).toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + ' KB'
      : (size / (1024 * 1024)).toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + ' MB'
  return <div className={'composer-file' + (image ? ' composer-image' : '')} title={item.name}>
    {image ? <img src={image} alt={item.name} onError={() => setImageFailed(true)} /> : <>
      <span className={'composer-file-icon ' + ext.toLowerCase()}><FileText size={18} aria-hidden="true" /></span>
      <span className="composer-file-label"><strong>{item.name}</strong><small>{ext} {bytes}</small>
        {onLayout && !item.reuse && spec?.purpose === 'text_recognition' &&
          <label className="attachment-layout" title="同时解析文档中的图片、图表及文字">
            <input type="checkbox" checked={!!item.layout} disabled={disabled} onChange={event => onLayout(event.target.checked)} />图文解析
          </label>}
      </span>
    </>}
    <IconButton icon={X} label={'移除 ' + item.name} onClick={remove} disabled={disabled} />
  </div>
}

export function Composer({ draft, setDraft, options, setOptions, files, setFiles, sending, disabled, onSend, onStop, notify, voiceInput, attachmentMode, canThink, canSearch, connectSearch, connectModel, placeholder = '给 DeepRechat 发送消息' }) {
  const fileInput = useRef()
  const input = useRef()
  const voicePanel = useRef()
  const [voiceOpen, setVoiceOpen] = useState(false)
  const [dragging, setDragging] = useState(false)
  const addFiles = items => {
    const selection = selectAttachments(items, files, attachmentMode)
    setFiles(selection.files)
    if (selection.rejected.length) notify(selection.rejected.join('；'))
  }
  const fileDrag = event => event.dataTransfer.types.includes('Files')

  useEffect(() => {
    if (!input.current) return
    input.current.style.height = 'auto'
    if (!draft) return
    input.current.style.height = Math.min(input.current.scrollHeight, 168) + 'px'
  }, [draft])
  useEffect(() => {
    if (!voiceOpen || !voiceInput) return
    const dismiss = event => {
      if (!voicePanel.current?.contains(event.target)) setVoiceOpen(false)
    }
    const escape = event => {
      if (event.key === 'Escape') {
        setVoiceOpen(false)
        voicePanel.current?.querySelector('button')?.focus()
      }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [voiceOpen, voiceInput])
  const toggle = name => setOptions({ ...options, [name]: !options[name] })
  const unsupportedFiles = files.some(file => !acceptsAttachment(attachmentMode, file.name))
  const readyToSend = !disabled && !unsupportedFiles && !!(draft.trim() || files.length)
  const attach = attachmentMode !== 'none'
  const submit = () => { if (readyToSend && !sending) onSend() }
  return <form className={'composer' + (dragging ? ' drag-over' : '')} onSubmit={event => { event.preventDefault(); submit() }}
    onDragOver={event => {
      if (!fileDrag(event)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = sending || !attach ? 'none' : 'copy'
      if (!sending && attach) setDragging(true)
    }} onDragLeave={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false)
    }} onDrop={event => {
      if (!fileDrag(event)) return
      event.preventDefault()
      setDragging(false)
      if (!sending) addFiles(event.dataTransfer.files)
    }}>
    {dragging && <span className="composer-drop-label" role="status"><Paperclip size={15} />松开添加附件</span>}
    {files.length > 0 && <div className="file-list compose-files" aria-label="待发送附件">{files.map(file =>
      <ComposerFile key={file.id} item={file} disabled={sending} remove={() => setFiles(files.filter(item => item !== file))}
        onLayout={attachmentMode === 'official' ? layout => setFiles(files.map(item => item.id === file.id ? { ...item, layout } : item)) : undefined} />
    )}</div>}
    <textarea ref={input} value={draft} onChange={event => setDraft(event.target.value)}
      maxLength={12000} rows={1} aria-label="消息" placeholder={placeholder}
      onPaste={event => { if (!sending && event.clipboardData.files.length) { event.preventDefault(); addFiles(event.clipboardData.files) } }}
      onKeyDown={event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
          event.preventDefault()
          submit()
        }
      }} />
    <div className="compose-bar">
      <div className="tool-row">
        <button type="button" className="chip" disabled={!canThink} title={canThink ? undefined : '当前线路无法手动控制深度思考'} aria-pressed={options.thinking} onClick={() => toggle('thinking')}><Atom size={15} />深度思考</button>
        <button type="button" className="chip" disabled={!canSearch && !connectSearch} title={canSearch ? undefined : '智能搜索需使用官方 DeepSeek'} aria-pressed={canSearch ? options.search : undefined}
          aria-haspopup={canSearch ? undefined : connectSearch ? 'dialog' : undefined} onClick={canSearch ? () => toggle('search') : connectSearch}><Globe size={15} />智能搜索</button>
      </div>
      <div className="tool-row end">
        {voiceInput && <div className="relative" ref={voicePanel}>
          <IconButton icon={Mic} label="语音输入" disabled={sending} aria-expanded={voiceOpen} onClick={() => setVoiceOpen(!voiceOpen)} />
          {voiceOpen && <div className="popover compose-popover">
            <VoiceInput disabled={sending} onText={value => {
              setDraft((draft ? draft + ' ' + value : value).slice(0, 12000))
              setVoiceOpen(false)
              input.current?.focus()
            }} notify={notify} />
          </div>}
        </div>}
        <input ref={fileInput} type="file" accept={attachmentAccept(attachmentMode)} multiple hidden onChange={event => { addFiles(event.target.files); event.target.value = '' }} />
        <IconButton icon={Paperclip} label="添加附件" title={attachmentModeHelp[attachmentMode] ?? '添加附件'} disabled={sending || !attach} onClick={() => fileInput.current.click()} />
        {sending ? <button type="button" className="send-button" onClick={onStop} aria-label="停止生成" title="停止生成"><Square size={15} fill="currentColor" /></button>
          : <button className="send-button" disabled={!readyToSend} aria-label="发送消息" title="发送消息"><ArrowUp size={19} /></button>}
      </div>
    </div>
    {unsupportedFiles && <div className="compose-notice">{attachmentModeHelp[attachmentMode]}</div>}
    {connectModel && (options.thinking || options.search) && <div className="compose-notice">
      模拟模式无法返回思考和联网过程。<button type="button" className="text-button" onClick={connectModel}>连接 API</button>
    </div>}
  </form>
}

function branchEnd(chat, id) {
  let current = id
  for (let i = 0; i < chat.messages.length; i++) {
    const next = chat.messages.findLast(message => message.parent === current)
    if (!next) break
    current = next.id
  }
  return current
}

export function Conversation({ chat, persona, patch, generate, bindFile, notify, live, nativeTools, attachmentMode, canThink, canSearch, voice, activeSource, onSources }) {
  const [count, setCount] = useState(48)
  const [follow, setFollow] = useState(true)
  const [editing, setEditing] = useState(null)
  const [edited, setEdited] = useState('')
  const [openMenu, setOpenMenu] = useState(null)
  const [copied, setCopied] = useState(null)
  const [jump, setJump] = useState(null)
  const view = useRef()
  const path = ancestors(chat)
  const pathNodes = persona ? new Map(path.map(message => [message.id, message])) : null
  const firstRole = chat.bindings.root
  const opening = persona && count >= path.length && (!path.length ? persona : !chat.imported && firstRole)
  const withPortrait = role => role && role.id === persona?.id ? { ...role, coverVersion: persona.coverVersion } : role
  const current = path.at(-1)
  const recentQuestion = path.findLast(message => message.role === 'user' && !message.importPlaceholder)?.id
  const prevChat = useRef(chat.id)
  useEffect(() => {
    if (prevChat.current !== chat.id) {
      prevChat.current = chat.id
      setCount(48)
      setFollow(true)
      setEditing(null)
      setOpenMenu(null)
    }
    if (follow && view.current) view.current.scrollTop = view.current.scrollHeight
  }, [chat, follow])
  useEffect(() => {
    if (jump) {
      document.getElementById('m-' + jump)?.scrollIntoView({ block: 'center' })
      setJump(null)
    }
  }, [count, jump])
  const showNode = id => {
    setFollow(false)
    const position = path.findIndex(node => node.id === id)
    if (position >= 0) {
      setCount(Math.max(count, path.length - position))
      setJump(id)
    }
  }
  const copy = async message => {
    try {
      await navigator.clipboard.writeText(message.text || message.template)
      setCopied(message.id)
      setTimeout(() => setCopied(value => value === message.id ? null : value), 1300)
    } catch { notify('复制失败，请手动选择正文。') }
  }
  return <div className="message-viewport" ref={view} onScroll={event => {
    const el = event.currentTarget
    setFollow(el.scrollHeight - el.clientHeight - el.scrollTop < 115)
  }}>
    <div className="message-column">
      {path.length > count && <button className="button small load-more" onClick={() => { setFollow(false); setCount(count + 48) }}>加载更早的消息</button>}
      {opening?.opening && <article className="story-opening">
        <RolePicture role={withPortrait(opening)} />
        <div><small>{opening.name} · 开场</small><p>{opening.opening}</p></div>
      </article>}
      {!path.length && !opening?.opening && <div className="empty-conversation">
        {persona ? <RolePicture className="avatar large" role={persona} />
          : <img src={brandIcon} width="56" height="56" alt="" />}
        <h2>{persona?.name ?? '新对话'}</h2>
        <small>发一条消息开始</small>
      </div>}
      {path.slice(-count).filter(message => !message.importPlaceholder).map(message => {
        const isUser = message.role === 'user'
        const siblings = chat.messages.filter(node => node.parent === message.parent)
        const branch = siblings.findIndex(node => node.id === message.id)
        const disabled = chat.status === 'generating' || chat.archived
        const complete = /^(done|length|stopped)$/.test(message.status)
        const canRegenerate = !isUser && message.parent && !chat.messages.find(node => node.id === message.parent)?.importPlaceholder
        const { sources, marks } = isUser ? { sources: [], marks: [] } : answerSources(message)
        const sourceKey = message.id + ':citations'
        const openSources = (selected = sources) => onSources({ title: message.sourceId === undefined ? '引用来源' : '对话来源', sources: selected,
          key: selected === sources ? sourceKey : sourceKey + ':' + selected.map(item => item.number).join(',') })
        const recent = message.id === current?.id || message.id === recentQuestion
        const parent = pathNodes?.get(message.parent)
        const speaker = !isUser && persona && (parent && Object.hasOwn(parent, 'persona')
          ? parent.persona : firstRole ?? (chat.imported ? persona : null))
        return <article id={'m-' + message.id} key={message.id} className={'message ' + (isUser ? 'from-user' : 'from-assistant') + (recent ? ' recent' : '') + (speaker ? ' with-story-avatar' : '')}>
          {speaker && <RolePicture role={withPortrait(speaker)} className="avatar story-turn-avatar" />}
          {!isUser && message.status === 'generating' && !message.text && !message.thinking &&
            !message.process?.length && !message.searchSteps?.length && (message.filePending || !(live && message.options?.thinking)) &&
            <div className="reply-working" role="status"><LoaderCircle size={14} className="spin" />{message.filePending ? '正在读取附件' : '正在生成'}</div>}
          {editing === message.id ? <form className="edit-message" onSubmit={event => {
            event.preventDefault()
            if (edited.trim()) { generate('edit', message.id, edited, [], message.options); setEditing(null) }
          }}>
            <textarea aria-label="编辑提问" value={edited} onChange={event => setEdited(event.target.value)} maxLength={12000} />
            <div className="actions"><button type="button" className="button small" onClick={() => setEditing(null)}>取消</button><button className="button primary small" disabled={!edited.trim()}>保存并生成</button></div>
          </form> : <>
            {!!message.files?.length && <div className="file-list message-files">{message.files.map((file, i) => <div className="message-file" key={(file.id ?? 'missing') + i}>
              {file.id && file.image && <a href={'/api/files/' + file.id} target="_blank" rel="noreferrer"><img loading="lazy" src={'/api/files/' + file.id} alt={file.name} /></a>}
              <span className="file-chip"><Paperclip size={14} />
                {file.id ? <a href={'/api/files/' + file.id} download={file.name}>{file.name}</a> : <span>{file.name} · 原文件缺失</span>}
                {file.id ? <button disabled={disabled || !acceptsAttachment(attachmentMode, file.name)} onClick={() => bindFile(file)}>引用</button> : <button disabled={disabled || attachmentMode === 'none'} onClick={() => bindFile(null)}>补传</button>}
              </span>
            </div>)}</div>}
            {!isUser && !(message.filePending && message.status === 'generating') && <ReplyProcess message={message} live={live} activeSource={activeSource} onSources={onSources} />}
            {message.text && (isUser ? <div className="user-bubble">{message.text}</div> : <div className="markdown">
              <Suspense fallback={<p>{message.text}</p>}><ReplyMarkdown text={message.text} complete={complete} sources={sources} marks={marks} onSources={openSources} /></Suspense>
            </div>)}
            {message.template && <div className="system-note">{message.template}</div>}
            {message.status === 'refused' && <div className="system-note">此回复未通过内容审核。可以换一种问法。</div>}
            {message.status === 'error' && <div className="system-note">{message.error ?? '原回复未完成。'}</div>}
            {message.status === 'stopped' && <div className="muted small-text">已停止生成</div>}
            {message.status === 'length' && <div className="muted small-text">本轮达到输出长度上限</div>}
            {sources.length > 0 && message.text && message.status !== 'generating' && <button type="button" className="answer-sources"
              aria-expanded={activeSource === sourceKey} onClick={() => openSources()}>
              <span className="process-site-icons" aria-hidden="true">{sources.slice(0, 4).map(source => <SourceIcon source={source} key={source.url} />)}</span>
              <span>{sources.length} 个网页</span>
            </button>}
            {message.trimmed && !isUser && <details className="thought"><summary>本次参考最近对话和相关片段</summary>
              {message.excerpts?.map((id, i) => <button className="text-button" key={id} onClick={() => showNode(id)}>查看来源 {i + 1}</button>)}
            </details>}
            {message.status !== 'generating' && <div className="message-actions">
              {(message.text || message.template) && <IconButton icon={copied === message.id ? Check : Copy} label="复制" onClick={() => copy(message)} />}
              {!isUser && live && nativeTools && ['done', 'length'].includes(message.status) && message.text && !chat.omitted.includes(message.id) &&
                <Speak chat={chat.id} node={message.id} notify={notify} voice={voice} />}
              {isUser && <IconButton icon={Pencil} label="编辑提问" disabled={disabled} onClick={() => { setEditing(message.id); setEdited(message.text) }} />}
              {canRegenerate && <IconButton icon={RotateCcw} label="重新生成" disabled={disabled} onClick={() => generate('regenerate', message.id, '', [], message.options)} />}
              <div className="relative"><IconButton icon={Ellipsis} label="消息选项" disabled={disabled} onClick={() => setOpenMenu(openMenu === message.id ? null : message.id)} />
                {openMenu === message.id && <div className="popover message-popover">
                  {canRegenerate && live && canThink && <button onClick={() => {
                    generate('regenerate', message.id, '', [], { ...blankOptions, ...message.options, thinking: true, search: canSearch })
                    setOpenMenu(null)
                  }}>{canSearch ? '开启深度思考与联网重试' : '开启深度思考重试'}</button>}
                  {message.text && <button onClick={() => { patch({ action: chat.omitted.includes(message.id) ? 'include' : 'exclude', node: message.id }); setOpenMenu(null) }}>{chat.omitted.includes(message.id) ? '恢复引用此消息' : '今后不引用这条'}</button>}
                  {!isUser && message.sourceId === undefined && complete && message.text && !message.apiBlocks?.some(block => block.type !== 'text') &&
                    <button onClick={() => { generate('continue', message.id, '', [], blankOptions); setOpenMenu(null) }}>继续生成</button>}
                </div>}
              </div>
              {isUser && current?.id === message.id && <button className="text-button" disabled={disabled} onClick={() => generate('edit', message.id, message.text, [])}>重新提问</button>}
              {siblings.length > 1 && <div className="branches">
                <IconButton icon={ChevronLeft} label="上一个分支" disabled={disabled || branch < 1} onClick={() => patch({ action: 'select', node: branchEnd(chat, siblings[branch - 1].id) })} />
                <span>{branch + 1}/{siblings.length}</span>
                <IconButton icon={ChevronRight} label="下一个分支" disabled={disabled || branch >= siblings.length - 1} onClick={() => patch({ action: 'select', node: branchEnd(chat, siblings[branch + 1].id) })} />
              </div>}
            </div>}
          </>}
        </article>
      })}
    </div>
    {!follow && <button className="scroll-bottom icon-button" aria-label="回到最新消息" onClick={() => { setFollow(true); view.current.scrollTop = view.current.scrollHeight }}><ChevronDown size={18} /></button>}
  </div>
}
