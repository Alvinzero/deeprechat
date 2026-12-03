import React, { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, ArrowLeft, ChevronDown, CirclePlus, Compass, ContactRound, History, ImagePlus, MessageSquare, Star, PanelRight, Menu, PanelLeftClose, PanelLeftOpen, Search, UserRound, X } from 'lucide-react'
import { createParser } from 'eventsource-parser'
import brandIcon from './assets/deeprechat-orbit.png'
import brandWordmark from './assets/deeprechat-wordmark.png'
import { api, asBase64 } from './api.mjs'
import { blankOptions, Composer, Conversation, IconButton } from './Chat.jsx'
import ChatHistory from './ChatHistory.jsx'
import { RoleCatalogue, StoryHome, roleStories, storyPreset } from './RoleWorld.jsx'
import { Management } from './Billing.jsx'
import AccountDock from './AccountDock.jsx'
import HistoryCenter from './HistoryCenter.jsx'
import ImportDialog from './ImportDialog.jsx'
import { Dialog, RoleEditor, Settings, StoryCoverDialog, readRoleCover } from './Pages.jsx'
import { RolePicture } from './RoleImages.jsx'
import { SourcePanel } from './ReplyProcess.jsx'
import { acceptsAttachment, attachmentAccept, attachmentModeHelp, attachmentSelectionError, selectAttachments } from '../shared/attachment-formats.mjs'
import { presetRoles } from '../shared/preset-roles.mjs'
import { roleAt } from '../shared/conversation.mjs'
import { applyReplyEvent } from '../shared/reply-process.mjs'

const legacyRolePage = () => window.location.hash === '#characters'
const readRoute = () => legacyRolePage() ? 'roles' : window.location.hash.slice(1) || 'new'
const draftKey = route => route.startsWith('chat/') ? route.slice(5) : 'new'
const emptyDraft = { text: '', files: [], options: blankOptions }
const chatRoute = id => 'chat/' + id
const roleRailMedia = '(max-width: 1119px)'
const readChatModes = () => {
  try {
    const saved = JSON.parse(localStorage.getItem('deeprechat-chat-modes'))
    return { thinking: saved?.thinking === true, search: saved?.search === true }
  } catch { return { thinking: false, search: false } }
}

export default function App() {
  const [route, setRoute] = useState(readRoute)
  const [bootstrap, setBootstrap] = useState(null)
  const [chats, setChats] = useState([])
  const [cards, setCards] = useState([])
  const [quota, setQuota] = useState(null)
  const [cache, setCache] = useState({})
  const [drafts, setDrafts] = useState({})
  const [chatModes, setChatModes] = useState(readChatModes)
  const [sources, setSources] = useState(null)
  const [openSide, setOpenSide] = useState(false)
  const [compactRoleRail, setCompactRoleRail] = useState(() => matchMedia(roleRailMedia).matches)
  const [coverTarget, setCoverTarget] = useState(null)
  const [openedRoleRail, setOpenedRoleRail] = useState(() => legacyRolePage() ? true : null)
  const [narrowSide, setNarrowSide] = useState(() => localStorage.getItem('deeprechat-sidebar') === 'collapsed')
  const [historyTab, setHistoryTab] = useState('all')
  const [historySearchFirst, setHistorySearchFirst] = useState(false)
  const historyBack = useRef('new')
  const [favorites, setFavorites] = useState([])
  const [catalogueView, setCatalogueView] = useState(() => legacyRolePage() ? '我的角色' : '发现')
  const favoriteView = catalogueView === '收藏'
  const [historyReady, setHistoryReady] = useState(false)
  const [theme, setTheme] = useState(() => localStorage.getItem('xuyu-theme') || 'system')
  const [voice, setVoice] = useState(() => localStorage.getItem('deeprechat-voice') === 'tide' ? 'tide' : 'stella')
  const [voiceInput, setVoiceInput] = useState(() => localStorage.getItem('deeprechat-voice-input') === 'on')
  const [settingsTab, setSettingsTab] = useState('display')
  const [dialog, setDialog] = useState(null)
  const [switchingSearch, setSwitchingSearch] = useState(false)
  const [toast, setToast] = useState('')
  const [titleEdit, setTitleEdit] = useState('')
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [pickedRole, setPickedRole] = useState('')
  const [roleEditor, setRoleEditor] = useState(null)
  const [extracting, setExtracting] = useState(false)
  const [sending, setSending] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [sessionError, setSessionError] = useState('')
  const [roleMinutes, setRoleMinutes] = useState(0)
  const [reminder, setReminder] = useState(null)
  const [identityNotice, setIdentityNotice] = useState(false)
  const browserSession = useRef(null)
  const pending = useRef(null)
  const notifyTimer = useRef(null)
  const uploadInput = useRef()
  const creating = useRef(false)
  const routeChange = useRef(null)
  const id = route.startsWith('chat/') ? route.slice(5) : null
  const settingsRoute = route === 'settings' || route === 'settings/api'
  const home = route === 'new' || settingsRoute
  const settingsOpen = dialog === 'settings' || (!dialog && settingsRoute)
  const chat = id ? cache[id] : null
  const persona = chat ? roleAt(chat) : null
  const ownedRole = persona && cards.find(card => card.id === persona.id)
  const personaCard = persona && { ...persona, coverVersion: ownedRole?.coverVersion }
  const savedDraft = drafts[draftKey(route)] ?? emptyDraft
  const draft = { ...savedDraft, options: persona ? savedDraft.personaOptions ?? blankOptions : { ...savedDraft.options, ...chatModes } }
  const activeSources = sources?.chatId === id ? sources : null
  const recent = chats.filter(item => !item.archived)
  const stories = roleStories(recent)
  const roleOverview = route === 'roles'
  const historyView = route === 'history' || route === 'import'
  const roleView = roleOverview || !!persona
  const historyAvailable = historyReady || (!!bootstrap && !bootstrap.account)
  const firstStory = roleOverview && historyAvailable && !stories.length
  const railOpen = !!bootstrap && roleView && !firstStory && !activeSources && (openedRoleRail ?? (roleOverview && !compactRoleRail))
  const visiblePresets = presetRoles.filter(role => (role.story || role.id === persona?.id) && (!role.intimate || bootstrap?.intimate))
  const trial = !!persona && bootstrap?.mode === 'demo' && !!bootstrap.storyTrial
  const personaPreview = !!persona && bootstrap?.mode === 'demo' && !trial
  const busy = sending || chat?.status === 'generating'
  const nativeTools = bootstrap?.provider !== 'compatible'
  const storyTools = nativeTools && !trial
  const attachmentMode = trial ? 'none' : bootstrap?.tools?.attachments ?? (nativeTools ? 'official' : 'none')
  const canThink = !!bootstrap && !trial && (bootstrap?.tools?.thinking ?? nativeTools)
  const canSearch = !!bootstrap && !trial && (bootstrap?.tools?.search ?? nativeTools)
  const offerSearchConnection = !!bootstrap && !canSearch && !trial
  const composerOptions = allowedOptions(draft.options)
  const thirdParty = bootstrap?.source === 'platform' ? { model:bootstrap.platformModel } : bootstrap?.connections?.compatible
  const notify = message => {
    setToast(message)
    clearTimeout(notifyTimer.current)
    notifyTimer.current = setTimeout(() => setToast(''), 4500)
  }
  const go = next => {
    setRoute(next)
    if (readRoute() !== next) {
      routeChange.current = next
      window.location.hash = next
    }
    setOpenedRoleRail(null)
    setCatalogueView('发现')
    setOpenSide(false)
    setDialog(null)
    setSources(null)
  }
  const cacheChat = conversation => { if (conversation) setCache(old => ({ ...old, [conversation.id]: conversation })) }
  const changeDraft = (value, key = draftKey(route)) => setDrafts(old => ({
    ...old, [key]: { ...(old[key] ?? emptyDraft), ...value },
  }))
  const syncTheme = value => {
    setTheme(value)
    localStorage.setItem('xuyu-theme', value)
  }
  const syncVoice = value => {
    setVoice(value)
    localStorage.setItem('deeprechat-voice', value)
  }
  const syncVoiceInput = enabled => {
    setVoiceInput(enabled)
    localStorage.setItem('deeprechat-voice-input', enabled ? 'on' : 'off')
  }
  const refresh = async () => {
    if (!browserSession.current?.account) return
    const owner = browserSession.current.account.id
    const [nextChats, nextCards, budget, saved] = await Promise.all([api('/chats'), api('/characters'), api('/quota'), api('/role-favorites')])
    if (owner !== browserSession.current?.account?.id) return
    setChats(nextChats); setCards(nextCards); setQuota(budget); setFavorites(saved); setHistoryReady(true)
  }
  async function refreshWallet() {
    const owner = browserSession.current?.account?.id
    if (!owner) return
    try {
      const budget = await api('/quota')
      if (owner === browserSession.current?.account?.id) setQuota(budget)
    } catch {
      if (owner === browserSession.current?.account?.id) notify('额度刷新失败，请稍后重试。')
    }
  }
  async function accountChanged(allowGuest = false) {
    const before = browserSession.current?.account?.id
    let data = await api('/bootstrap')
    if (!data.account && allowGuest && data.guest) {
      data = { ...data, account: await api('/auth/guest', { method: 'POST' }) }
    }
    browserSession.current = data
    setBootstrap(data)
    if (before && before !== data.account?.id) {
      setChats([]); setCards([]); setCache({}); setDrafts({}); setQuota(null); setFavorites([]); setHistoryReady(false); setIdentityNotice(false); setRoleDraft(null)
    }
    if (data.account?.email || data.account?.username) {
      await api('/wallet/activate',{method:'POST'}).catch(error => notify(error.message))
    }
    if (data.account) await refresh()
    return data
  }
  function updateModel(status, owner) {
    if (browserSession.current?.account?.id !== owner) return
    const data = { ...browserSession.current, ...status }
    browserSession.current = data
    setBootstrap(data)
  }
  const syncAccount = async () => {
    const previousOwner = browserSession.current?.account?.id
    const data = await accountChanged()
    if (data.account) localStorage.removeItem('xuyu-logged-out')
    else localStorage.setItem('xuyu-logged-out', '1')
    if (id && previousOwner !== data.account?.id) go('new')
    if (route === 'admin' && data.admin) setDialog(null)
  }

  useEffect(() => {
    const handleRoute = () => {
      const legacy = legacyRolePage()
      const next = readRoute()
      if (legacy) history.replaceState(history.state, '', '#roles')
      else if (routeChange.current === next) { routeChange.current = null; return }
      routeChange.current = null
      setOpenedRoleRail(legacy ? true : null)
      setCatalogueView(legacy ? '我的角色' : '发现')
      setRoute(next)
      setDialog(null)
      setSources(null)
    }
    window.addEventListener('hashchange', handleRoute)
    if (legacyRolePage()) handleRoute()
    accountChanged(!localStorage.getItem('xuyu-logged-out')).catch(error => setSessionError(error.message))
    return () => { window.removeEventListener('hashchange', handleRoute); clearTimeout(notifyTimer.current) }
  }, [])
  useEffect(() => {
    const media = matchMedia(roleRailMedia)
    const resize = event => setCompactRoleRail(event.matches)
    media.addEventListener('change', resize)
    return () => media.removeEventListener('change', resize)
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])
  useEffect(() => {
    if (!persona || identityNotice) return
    setIdentityNotice(true)
    notify('你正在与 AI 角色互动，可以随时退出角色。')
  }, [persona?.id, identityNotice])
  useEffect(() => {
    if (!persona) { setRoleMinutes(0); return }
    const tick = setInterval(() => { if (document.visibilityState === 'visible') setRoleMinutes(value => value + 1) }, 60000)
    return () => clearInterval(tick)
  }, [!!persona])
  useEffect(() => {
    if (roleMinutes > 0 && roleMinutes % 120 === 0) setReminder('duration')
  }, [roleMinutes])
  useEffect(() => {
    if (!id || !bootstrap?.account) return
    let stale = false
    setLoadError('')
    api('/chats/' + id).then(value => { if (!stale && pending.current?.chat !== id) cacheChat(value) })
      .catch(error => { if (!stale) setLoadError(error.message) })
    return () => { stale = true }
  }, [id, bootstrap?.account?.id])
  useEffect(() => {
    if (!id || chat?.status !== 'generating' || pending.current?.chat === id) return
    const timer = setInterval(() => api('/chats/' + id).then(cacheChat).catch(() => {}), 1800)
    return () => clearInterval(timer)
  }, [id, chat?.status, sending])

  const ensureAccount = async () => {
    if (browserSession.current?.account) return true
    if (!browserSession.current?.guest) {
      go('settings')
      notify('请登录后继续。')
      return false
    }
    localStorage.removeItem('xuyu-logged-out')
    return !!(await accountChanged(true)).account
  }
  const openChat = chatId => go(chatRoute(chatId))
  const makeChat = async (card, resume = false) => {
    if (creating.current) return
    creating.current = true
    try {
      if (!await ensureAccount()) return
      const conversation = await api('/chats', { method: 'POST', body: card ? { card, resume } : {} })
      cacheChat(conversation)
      openChat(conversation.id)
      await refresh()
      return conversation
    } catch (error) { notify(error.message) } finally { creating.current = false }
  }

  const patch = async (body, target = id) => {
    if (!target) return false
    try {
      cacheChat(await api('/chats/' + target, { method: 'PATCH', body }))
      await refresh()
      return true
    } catch (error) { notify(error.message); return false }
  }

  function allowedOptions(options) {
    return {
      thinking: canThink && options.thinking === true,
      search: canSearch && options.search === true,
      urls: storyTools && options.urls === true,
    }
  }

  async function generate(action = 'send', anchor = chat?.current ?? null, content = draft.text, files = draft.files, options = draft.options) {
    if (pending.current || chat?.status === 'generating') return
    if (files.some(file => !acceptsAttachment(attachmentMode, file.name))) return notify(attachmentModeHelp[attachmentMode])
    const owner = browserSession.current?.account?.id
    const dependency = persona && /(?:只有你能理解我|没有你我活不下去|我只需要你|我已经不需要现实中的朋友)/u.test(content)
    if (dependency) setReminder('dependence')
    const operation = crypto.randomUUID()
    const request = { id: operation, chat: id, owner }
    pending.current = request
    setSending(true)
    let confirmed = false
    let target = id
    const clearDraft = () => { if (action === 'send') changeDraft({ text: '', files: [] }, target) }
    try {
      if (!target) {
        const conversation = await makeChat()
        if (!conversation) return
        target = conversation.id
        request.chat = target
        if (action === 'send') {
          changeDraft({ text: content, files, options }, target)
          changeDraft(emptyDraft, 'new')
        }
      }
      request.owner = browserSession.current?.account?.id
      const packed = await Promise.all(files.filter(item => item.file).map(async item =>
        ({ name: item.name, data: await asBase64(item.file), layout: item.layout })))
      const response = await api('/chats/' + target + '/generate', { method: 'POST', body: {
        id: operation, action, anchor, content, files: packed, reuse: files.filter(item => item.reuse).map(item => item.id),
        options: allowedOptions(options ?? draft.options),
      } })
      if (!response.body) {
        cacheChat(response.chat)
        clearDraft()
        return
      }
      let finalReceived = false
      const parser = createParser({ onEvent: event => {
        const value = JSON.parse(event.data)
        if (request.owner !== browserSession.current?.account?.id) return
        if (value.start) { cacheChat(value.start); confirmed = true; clearDraft(); return }
        if (Object.hasOwn(value, 'final')) { finalReceived = true; cacheChat(value.final); return }
        if (value.heartbeat) return
        setCache(old => {
          const previous = old[target]
          if (!previous) return old
          const messages = previous.messages.map(message => {
            return message.id === previous.current ? applyReplyEvent(message, value) : message
          })
          return { ...old, [target]: { ...previous, messages } }
        })
      } })
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      while (true) {
        const next = await reader.read()
        if (next.done) break
        parser.feed(decoder.decode(next.value, { stream: true }))
      }
      if (!finalReceived) {
        const recovered = await api('/chats/' + target).catch(() => null)
        if (recovered?.operation === operation && !confirmed) clearDraft()
        cacheChat(recovered)
      }
    } catch (error) {
      notify(error.message)
      if (target) {
        const recovered = await api('/chats/' + target).catch(() => null)
        if (recovered?.operation === operation && !confirmed) clearDraft()
        cacheChat(recovered)
      }
    } finally {
      pending.current = null
      setSending(false)
      refresh().catch(() => {})
    }
  }

  const confirmDelete = target => {
    setDeleteTarget(target)
    setDialog('delete')
  }
  const removeChat = async () => {
    const target = deleteTarget?.id
    if (!target || deleting) return
    setDeleting(true)
    try {
      await api('/chats/' + target, { method: 'DELETE' })
      changeDraft(emptyDraft, target)
      setCache(old => { const next = { ...old }; delete next[target]; return next })
      if (readRoute() === chatRoute(target)) go('new')
      else setDialog(current => current === 'delete' ? null : current)
      setDeleteTarget(null)
      await refresh()
      notify('对话已删除。')
    } catch (error) { notify(error.message) }
    finally { setDeleting(false) }
  }
  const copyChatLink = async chat => {
    try {
      const link = new URL(location.href)
      link.hash = chatRoute(chat.id)
      await navigator.clipboard.writeText(link.href)
      notify('链接已复制，仅本账户可打开。')
    } catch { notify('无法复制链接。') }
  }

  const toggleSide = () => {
    if (matchMedia('(max-width: 760px)').matches) {
      setOpenSide(!openSide)
      return
    }
    setNarrowSide(!narrowSide)
    localStorage.setItem('deeprechat-sidebar', narrowSide ? 'expanded' : 'collapsed')
  }
  const openHistory = (focusSearch = false) => {
    if (route !== 'history' && route !== 'import') {
      historyBack.current = id || route === 'roles' ? route : 'new'
      setHistoryTab('all')
    }
    setHistorySearchFirst(focusSearch)
    go('history')
    if (focusSearch) requestAnimationFrame(() => document.querySelector('.library-search input')?.focus())
  }
  const searchHistory = () => openHistory(true)
  const toggleArchive = async (item, archived = !item.archived) => {
    if (!await patch({ action: 'archiveChat', archived }, item.id)) return false
    if (archived && route === chatRoute(item.id)) {
      openHistory()
      setHistoryTab('archived')
    }
    notify(archived ? '已归档，可在归档箱恢复。' : '对话已恢复。')
    return true
  }
  const openHistoryItem = async item => {
    if (item.archived && !await toggleArchive(item, false)) return
    openChat(item.id)
  }
  const openWorkspace = async target => {
    try {
      if (target === 'import' && !await ensureAccount()) return
      if (target === 'import') { setOpenSide(false); setDialog('import') }
      else go(target)
    } catch (error) { notify(error.message) }
  }
  const openSettings = tab => {
    if (tab === 'account') refresh().catch(error => notify(error.message))
    setSettingsTab(tab)
    setDialog('settings')
  }
  const logout = async () => {
    try {
      await api('/auth/logout', { method: 'POST' })
      await syncAccount()
      go('new')
      notify('已退出登录。')
    } catch (error) { notify(error.message) }
  }
  const manageRoles = () => {
    go('roles')
    setCatalogueView('我的角色')
    setOpenedRoleRail(true)
  }
  const importHistory = () => openWorkspace('import')
  const showRoleRail = () => {
    setDialog(null)
    setSources(null)
    setCatalogueView('发现')
    if (firstStory) {
      requestAnimationFrame(() => document.querySelector('.role-welcome input')?.focus())
      return
    }
    setOpenedRoleRail(true)
    if (!compactRoleRail) requestAnimationFrame(() => document.querySelector('.role-rail input')?.focus())
  }
  const startOrResumeStory = (card, resume) => makeChat(card, resume)
  const openFavorites = () => {
    go('roles')
    setCatalogueView('收藏')
    setOpenedRoleRail(true)
  }
  const openAssistant = () => {
    if (home || id && chat && !persona && !chat.archived) { setOpenSide(false); return }
    const last = recent.find(item => !item.cardId)
    if (last) openChat(last.id)
    else go('new')
  }
  const openCompanion = () => {
    if (roleView) return
    if (stories[0]) openChat(stories[0].id)
    else go('roles')
  }
  const editStoryCover = story => {
    setCoverTarget(story)
    setDialog('story-cover')
  }
  const openRoleEditor = async editor => {
    try {
      if (!await ensureAccount()) return
      setRoleEditor(editor)
      setDialog('role-editor')
    } catch (error) { notify(error.message) }
  }
  const editChatRole = async () => {
    if (ownedRole) {
      await openRoleEditor({ fields: ownedRole, editing: ownedRole.id })
      return
    }
    try {
      const fields = { ...personaCard, name: personaCard.name.slice(0, 43) + ' 副本' }
      await openRoleEditor({ fields, cover: await readRoleCover(personaCard, true) })
    } catch (error) { notify(error.message) }
  }
  const roleSaved = async (role, target) => {
    setCards(previous => [role, ...previous.filter(card => card.id !== role.id)])
    setDialog(null)
    if (target && await patch({ action: 'bind', card: role.id, at: target.current }, target.id)) {
      openChat(target.id)
      notify('人设已应用，从故事原有分支接着聊。')
    } else notify(target ? '角色已保存，可在续聊设置中应用。' : '角色已保存。')
  }
  const toggleFavorite = async (id, favorite) => {
    if (!await ensureAccount()) return
    const owner = browserSession.current?.account?.id
    try {
      await api('/role-favorites/' + id, { method: 'PUT', body: { favorite } })
      if (owner === browserSession.current?.account?.id) {
        setFavorites(previous => favorite ? [...new Set([...previous, id])] : previous.filter(value => value !== id))
      }
    } catch (error) { notify(error.message) }
  }
  const startNew = () => {
    if (persona && roleView) startOrResumeStory(persona.id, false)
    else if (roleOverview) { setOpenSide(false); showRoleRail() }
    else go('new')
  }
  const roleIntro = () => {
    setPickedRole(persona?.id ?? '')
    setDialog('role')
  }
  const addReference = file => {
    if (attachmentMode === 'none' || file && !acceptsAttachment(attachmentMode, file.name)) return notify(attachmentModeHelp[attachmentMode])
    if (!file) return uploadInput.current.click()
    if (!draft.files.some(item => item.id === file.id)) {
      const files = [...draft.files, { ...file, reuse: true }]
      const error = attachmentSelectionError(files)
      if (error) return notify(error)
      changeDraft({ files })
      notify('已加入输入区。')
    }
  }
  const setComposerOptions = options => {
    if (persona) {
      changeDraft({ personaOptions: options })
      return
    }
    changeDraft({ options })
    const modes = { thinking: options.thinking, search: options.search }
    setChatModes(modes)
    localStorage.setItem('deeprechat-chat-modes', JSON.stringify(modes))
  }
  async function connectSearch() {
    if (!bootstrap?.connections?.deepseek) {
      openSettings('api')
      return
    }
    if (switchingSearch || busy) return
    const owner = bootstrap.account.id
    setSwitchingSearch(true)
    try {
      const status = await api('/model-connection', { method: 'PATCH', body: { provider: 'deepseek' } })
      if (owner !== browserSession.current?.account?.id) return
      updateModel(status, owner)
      setComposerOptions({ ...composerOptions, search: true })
      setDialog(previous => previous === 'search-connection' ? null : previous)
      notify('已切换到个人 DeepSeek，智能搜索已开启。')
    } catch (error) {
      notify(error.message)
    } finally {
      setSwitchingSearch(false)
    }
  }

  const showSources = selection => setSources(previous => previous?.key === selection.key && previous?.chatId === id
    ? null : { ...selection, chatId: id })
  const composer = <Composer draft={draft.text} setDraft={value => changeDraft({ text: value })}
    options={composerOptions} setOptions={setComposerOptions} attachmentMode={attachmentMode}
    canThink={canThink} canSearch={canSearch} connectSearch={offerSearchConnection ? () => setDialog('search-connection') : undefined}
    files={draft.files} setFiles={files => changeDraft({ files })}
    disabled={!bootstrap || chat?.archived || (sending && pending.current?.chat !== id)} sending={busy} onSend={() => generate()}
    onStop={() => { const target = pending.current?.chat || id; if (target) api('/chats/' + target + '/stop', { method: 'POST' }).catch(error => notify(error.message)) }}
    notify={notify} voiceInput={voiceInput && nativeTools && bootstrap?.mode === 'live'} connectModel={bootstrap?.mode === 'demo' ? () => openSettings('api') : undefined}
    placeholder={persona ? '继续和' + persona.name + '聊聊…' : undefined} />

  const catalogue = (close, inline) => <RoleCatalogue key={bootstrap.account?.id} cards={cards} stories={stories} current={persona?.id} intimate={bootstrap.intimate}
    launch={startOrResumeStory} view={catalogueView} setView={setCatalogueView} openEditor={openRoleEditor} refresh={refresh} notify={notify}
    favorites={favorites} onFavorite={toggleFavorite} close={close} inline={inline} />
  const opening = persona ? storyPreset(persona.id) : null
  const roleButtonLabel = persona ? '角色设定' : chat?.imported ? '续聊设置' : '使用角色'
  const showModes = home || roleOverview || !!id
  return <div className={'app-shell' + (railOpen && !compactRoleRail ? ' with-roles' : '') + (narrowSide ? ' sidebar-small' : '') + (activeSources ? ' with-sources' : '')}>
    {openSide && <button className="scrim" aria-label="收起导航" onClick={() => setOpenSide(false)} />}
    <aside className={'sidebar' + (openSide ? ' mobile-open' : '')} aria-label="主导航">
      <div className="side-brand">
        <button className="brand" onClick={() => go('new')} aria-label="DeepRechat 首页">
          <img className="brand-mark" src={brandIcon} alt="" width="32" height="32" />
          <img className="brand-wordmark" src={brandWordmark} alt="" width="540" height="94" />
        </button>
        <div className="side-actions">
          <IconButton icon={Search} label="搜索对话" onClick={searchHistory} />
          <IconButton icon={PanelLeftClose} label="收起边栏" onClick={toggleSide} />
        </div>
      </div>
      <div className="side-scroll">
        <nav className="side-nav" aria-label="探索空间">
          <button type="button" className="nav-item new-chat" onClick={startNew}><CirclePlus size={16} /><span>开启新对话</span></button>
          <h2 className="side-label">探索空间</h2>
          <button type="button" className="nav-item" onClick={openAssistant} aria-current={home || id && !roleView ? 'page' : undefined}>
            <MessageSquare size={16} /><span>智能助手</span>
          </button>
          <button type="button" className="nav-item" onClick={() => go('roles')} aria-current={roleView && !favoriteView ? 'page' : undefined}>
            <ContactRound size={17} /><span>角色宇宙</span>
          </button>
          <button type="button" className="nav-item" onClick={openFavorites} aria-current={favoriteView && roleView ? 'page' : undefined}>
            <Star size={16} /><span>我的收藏</span>
          </button>
        </nav>
        <ChatHistory key={bootstrap?.account?.id} chats={recent} activeId={id} onOpen={openChat} onBrowse={() => openHistory()}
          onRename={(item, title) => patch({ action: 'rename', title }, item.id)}
          onPin={item => patch({ action: 'pinChat', pinned: !item.pinnedAt }, item.id)}
          onCopy={copyChatLink} onArchive={toggleArchive} onDelete={confirmDelete} />
        <nav className="side-nav" aria-label="对话管理">
          <button type="button" className="nav-item" aria-current={['history', 'import'].includes(route) ? 'page' : undefined} onClick={() => openHistory()}>
            <History size={16} /><span>历史中心</span><small className="side-count">{recent.length}</small>
          </button>
          <button type="button" className="nav-item" onClick={importHistory}><ArrowDownToLine size={16} /><span>导入旧对话</span></button>
        </nav>
      </div>
      <AccountDock key={bootstrap?.account?.id} ready={!!bootstrap} account={bootstrap?.account} wallet={quota?.wallet}
        refreshWallet={refreshWallet} openSettings={openSettings} openMobile={() => setDialog('mobile-web')} logout={logout}
        openAdmin={bootstrap?.admin ? () => go('admin') : undefined} />
    </aside>

    <main className={'main' + (home ? ' welcome-main' : id ? ' conversation-main' : roleOverview ? ' role-universe-main' : historyView ? ' history-main' : '') + (persona ? ' role-conversation-main' : '')}>
      <header className={'top-bar' + (showModes ? ' with-chat-modes' : '')}>
        <div className="top-left"><IconButton className="icon-button mobile-menu-button" icon={Menu} label="打开导航" onClick={toggleSide} />
          {narrowSide && <div className="compact-navigation">
            <button className="brand" onClick={() => go('new')} aria-label="DeepRechat 首页"><img className="brand-mark" src={brandIcon} alt="" width="28" height="28" /></button>
            <div className="compact-actions">
              <IconButton icon={PanelLeftOpen} label="展开边栏" onClick={toggleSide} />
              <IconButton icon={Search} label="搜索对话" onClick={searchHistory} />
              <IconButton icon={CirclePlus} label="开启新对话" onClick={startNew} />
              <IconButton icon={ContactRound} label="角色宇宙" onClick={() => go('roles')} />
            </div>
          </div>}
          {id ? <button className="top-title" onClick={() => { if (chat) { setTitleEdit(chat.title); setDialog('chat') } }} disabled={!chat}>
            <span>{chat?.title ?? '对话'}</span><ChevronDown size={15} /></button> :
            historyView ? <button type="button" className="text-button history-back" onClick={() => go(historyBack.current)}><ArrowLeft size={16} />返回聊天</button> :
              !home && !roleOverview && <span className="top-section">工作台</span>}
        </div>
        {showModes && <nav className="top-mode" aria-label="聊天模式">
          <button type="button" aria-pressed={!roleView} onClick={openAssistant}>通用对话</button>
          <button type="button" aria-pressed={roleView} disabled={!historyAvailable && !sessionError && !roleView} onClick={openCompanion}>角色陪伴</button>
        </nav>}
        <div className="top-actions">
          {!historyView && <IconButton icon={History} label="打开历史中心" onClick={() => openHistory()} />}
          {roleView && !firstStory && <IconButton icon={PanelRight} label={railOpen ? '收起角色目录' : '发现角色'}
            aria-expanded={railOpen} onClick={railOpen ? () => setOpenedRoleRail(false) : showRoleRail} />}
          {chat && <button type="button" className="button small role-trigger" disabled={busy || (!persona && chat.archived)}
            onClick={persona ? editChatRole : roleIntro} aria-label={roleButtonLabel}>
            <UserRound size={15} /><span>{roleButtonLabel}</span></button>}
          <IconButton className="icon-button mobile-new-button" icon={CirclePlus} label="开启新对话" onClick={startNew} />
        </div>
      </header>
      {sessionError && <div className="inline-error session-error" role="alert">{sessionError}<button className="text-button" onClick={() => location.reload()}>重试</button></div>}
      {home && <div className="home">
        <section className="start">
          <h1><img className="brand-mark" src={brandIcon} alt="" width="36" height="36" />你好，让我们开始聊天吧</h1>
          {composer}
          <div className="home-story-links">
            {stories[0] && <button type="button" className="text-button" onClick={() => openChat(stories[0].id)}><History size={15} />继续上次故事</button>}
            <button type="button" className="text-button" onClick={() => go('roles')}><Compass size={15} />探索角色宇宙</button>
          </div>
        </section>
      </div>}
      {id && !chat && <div className="empty-state">{loadError || (!bootstrap?.account ? '请登录后打开对话。' : '正在打开对话…')}</div>}
      {persona && <div className="story-identity">
        <RolePicture role={personaCard} loading="eager" />
        <div><strong>{persona.name}</strong><p>{opening?.story.scene || persona.relationship || '虚构角色'}</p></div>
      </div>}
      {chat && <div className="conversation-body">
        <Conversation key={id} chat={chat} persona={personaCard} patch={patch} generate={generate} bindFile={addReference} notify={notify}
          live={bootstrap?.mode === 'live'} nativeTools={storyTools} attachmentMode={attachmentMode} canThink={canThink} canSearch={canSearch} voice={voice} activeSource={activeSources?.key} onSources={showSources} />
        <div className="bottom-compose">
          <input type="file" accept={attachmentAccept(attachmentMode)} multiple ref={uploadInput} hidden onChange={event => {
            const selection = selectAttachments(event.target.files, draft.files, attachmentMode)
            changeDraft({ files: selection.files })
            if (selection.rejected.length) notify(selection.rejected.join('；'))
            event.target.value = ''
          }} />
          {opening && !chat.messages.length && !draft.text && <div className="story-starters" aria-label="开场建议">
            {opening.story.starters.map(line => <button type="button" className="chip" key={line}
              onClick={() => { changeDraft({ text: line }); document.querySelector('.bottom-compose textarea')?.focus() }}>{line}</button>)}
          </div>}
          {personaPreview && <div className="story-model-note"><span>当前为演示回复。登录并使用本站额度，或连接个人 API，即可与角色聊天。</span>
            <button className="text-button" onClick={() => openSettings('api')}>连接 API</button></div>}
          {chat.archived ? <div className="archived-banner"><span>这段对话已归档。</span><button type="button" className="button small" onClick={() => toggleArchive(chat, false)}>恢复后继续</button></div> : composer}
          <div className="chat-footer">
            {persona && <span>虚构 AI 角色{trial ? ' · 站点试聊' : !nativeTools ? ' · ' + (thirdParty?.model ?? '第三方 API') : personaPreview ? ' · 演示模式' : ''}</span>}
            {!persona && (!nativeTools ? (bootstrap?.source === 'platform' ? '本站额度 · ' : '第三方 API · ') + (thirdParty?.model ?? '') : bootstrap?.mode === 'demo' ? '模拟模式 · 未调用真实模型' : bootstrap?.source === 'personal' ? '个人 DeepSeek API · deepseek-flash' : 'AI 生成内容可能有误，请自行核实。')}
          </div>
        </div>
      </div>}
      {roleOverview && bootstrap && <div className="page-scroll">
        {firstStory ? <section className="role-welcome">
          <header><h1>角色宇宙</h1><p>选一个喜欢的角色，开始你们的故事。</p></header>
          {catalogue(undefined, true)}
          <button className="text-button role-welcome-import" type="button" onClick={importHistory}><ArrowDownToLine size={16} />导入旧对话</button>
        </section> : historyAvailable ? <StoryHome stories={stories} cards={cards} open={openChat} discover={showRoleRail}
          importHistory={importHistory} manage={manageRoles} editCover={editStoryCover} /> : <p className="empty-state">正在加载角色故事…</p>}
      </div>}
      {route === 'admin' && bootstrap && <div className="page-scroll">{bootstrap.admin ? <Management/> :
        <section className="billing-admin"><h1>用户管理</h1><p>请使用管理员账号登录。</p><button className="button" onClick={() => openSettings('account')}>账号管理</button></section>}</div>}
      {historyView && <div className="page-scroll">
        <HistoryCenter key={bootstrap?.account?.id} chats={chats} cards={cards} tab={historyTab} setTab={setHistoryTab}
          searchFirst={historySearchFirst} ready={historyReady || !!bootstrap && !bootstrap.account} canExport={!!bootstrap?.account}
          open={openHistoryItem} importHistory={importHistory}
          saveTitle={(item, title) => patch({ action: 'rename', title }, item.id)}
          pin={item => patch({ action: 'pinChat', pinned: !item.pinnedAt }, item.id)}
          archive={toggleArchive} remove={confirmDelete} />
      </div>}
    </main>

    {railOpen && (compactRoleRail
      ? <Dialog title={favoriteView ? '我的收藏' : catalogueView === '我的角色' ? '角色目录' : '发现角色'} className="role-catalogue-dialog"
        close={() => setOpenedRoleRail(false)}>{catalogue()}</Dialog>
      : <aside className="role-rail" aria-label="角色目录">{catalogue(() => setOpenedRoleRail(false))}</aside>)}
    {activeSources && <SourcePanel {...activeSources} close={() => setSources(null)} />}
    {settingsOpen && bootstrap && <Settings bootstrap={bootstrap} quota={quota} theme={theme} setTheme={syncTheme} voice={voice} setVoice={syncVoice}
      voiceInput={voiceInput} setVoiceInput={syncVoiceInput} initialTab={dialog === 'settings' ? settingsTab : route === 'settings/api' ? 'api' : 'display'} updateModel={updateModel}
      refresh={refresh} notify={notify} onAccount={syncAccount} navigate={openWorkspace} manageRoles={manageRoles}
      onDataDeleted={async () => {
        setCache({}); setDrafts({})
        if (id) go('new')
        await refresh()
      }} close={() => settingsRoute ? go('new') : setDialog(null)} />}
    {dialog === 'search-connection' && <Dialog title="使用智能搜索" close={() => { if (!switchingSearch) setDialog(null) }}>
      <p>智能搜索需要官方 DeepSeek。切换后，后续对话使用个人 API 额度，可在设置中切回本站额度。</p>
      <div className="actions">
        <button type="button" className="button" disabled={switchingSearch} onClick={() => setDialog(null)}>取消</button>
        <button type="button" className="button primary" disabled={switchingSearch || busy} onClick={connectSearch}>
          {switchingSearch ? '正在切换…' : bootstrap?.connections?.deepseek ? '切换并开启搜索' : '连接官方 DeepSeek'}
        </button>
      </div>
    </Dialog>}
    {dialog === 'mobile-web' && <Dialog title="手机端使用" close={() => setDialog(null)}>
      <p>用手机浏览器打开 DeepRechat。也可以从浏览器菜单将网页添加到主屏幕。</p>
      <div className="actions"><button type="button" className="button primary small" onClick={async () => {
        try {
          await navigator.clipboard.writeText(window.location.origin + '/')
          notify('链接已复制。')
        } catch { notify('复制失败，可从浏览器地址栏复制。') }
      }}>复制网址</button></div>
    </Dialog>}
    {(dialog === 'import' || route === 'import' && !dialog) && bootstrap && <ImportDialog
      cards={[...visiblePresets.filter(role => role.story), ...cards.filter(card => !card.archived && (!card.intimate || bootstrap.intimate))]}
      initialRole={persona?.id} close={() => route === 'import' ? go('history') : setDialog(null)}
      onImported={async (result, destination) => {
        await refresh()
        openHistory()
        setHistoryTab(destination)
        notify(result.added ? `已导入 ${result.added.length} 段，跳过 ${result.skipped.length} 段。`
          : result.repeated ? '这份备份已恢复过。' : `已恢复 ${result.conversations} 段对话。`)
      }} />}
    {dialog === 'role-editor' && roleEditor && <RoleEditor editor={roleEditor} intimate={bootstrap?.intimate} saved={roleSaved} close={() => setDialog(null)} />}
    {dialog === 'story-cover' && coverTarget && <StoryCoverDialog key={coverTarget.id} story={coverTarget} close={() => setDialog(null)}
      saved={(storyId, coverVersion) => {
        setChats(previous => previous.map(item => item.id === storyId ? { ...item, coverVersion } : item))
        setDialog(null)
        notify(coverVersion ? '故事封面已更新。' : '已恢复默认故事封面。')
      }} />}
    {dialog === 'chat' && chat && <Dialog title="对话设置" close={() => setDialog(null)}>
      <form className="stack" onSubmit={async e => { e.preventDefault(); if (await patch({ action: 'rename', title: titleEdit })) setDialog(null) }}>
        <label>对话标题<input value={titleEdit} maxLength={120} aria-label="对话标题" onChange={e => setTitleEdit(e.target.value)} required /></label>
        <div className="actions"><button className="button primary small" disabled={!titleEdit.trim() || busy}>保存标题</button></div>
      </form>
      {persona && !chat.archived && ((ownedRole && !ownedRole.archived) || chat.imported) && <button type="button" className="button small story-version-button"
        onClick={roleIntro} disabled={busy}>故事角色版本<ChevronDown size={14} /></button>}
      <div className="dialog-footer"><a href={'/api/export?chat=' + chat.id} className="text-button" download><ArrowDownToLine size={16} />导出此对话</a>
        {persona && <button type="button" className="text-button" onClick={() => editStoryCover(chats.find(item => item.id === chat.id) || chat)}><ImagePlus size={16} />更换故事封面</button>}
        <button className="text-button danger" onClick={() => confirmDelete(chat)} disabled={busy}>删除对话</button></div>
    </Dialog>}
    {dialog === 'delete' && deleteTarget && <Dialog title="删除这段对话？" close={() => { if (!deleting) setDialog(null) }}>
      <p>「{deleteTarget.title}」的消息、记忆和附件将从本站移除。</p>
      <div className="actions"><button className="button" onClick={() => setDialog(null)} disabled={deleting}>取消</button>
        <button className="button danger solid" onClick={removeChat} disabled={deleting}>确认删除</button></div>
    </Dialog>}
    {dialog === 'role' && chat && <Dialog title={persona ? '故事角色版本' : '在此对话使用角色'} close={() => setDialog(null)}>
      {persona && <div className="role-preview"><RolePicture role={personaCard} />
        <div><strong>{persona.name} · 版本 {persona.version}</strong><p>{persona.description}</p></div></div>}
      <>
        <label className="stack">{persona ? '应用此角色的已保存设定' : '选择要使用的角色'}<select value={pickedRole} onChange={e => setPickedRole(e.target.value)}>
          <option value="">请选择</option>
          {visiblePresets.some(card => !persona || card.id === persona.id) && <optgroup label="预设角色">
            {visiblePresets.filter(card => !persona || card.id === persona.id).map(card => <option key={card.id} value={card.id}>{card.name}</option>)}
          </optgroup>}
          {cards.some(card => !card.archived && (!persona || card.id === persona.id)) && <optgroup label="我的角色">
            {cards.filter(card => !card.archived && (!persona || card.id === persona.id)).map(card =>
              <option key={card.id} value={card.id}>{card.name} · 版本 {card.version}</option>)}
          </optgroup>}
        </select></label>
        <p className="muted small-text">设定从下一条回复生效。本故事会保留已有记录和当前分支。</p>
      </>
      {chat.imported && <button className="text-button" onClick={() => setDialog('role-draft')}>从这一分支整理角色草稿</button>}
      <div className="actions">{persona && <button className="button" onClick={showRoleRail}>打开另一段故事</button>}
        <button className="button primary" disabled={!pickedRole || busy} onClick={async () => {
          if (await patch({ action: 'bind', card: pickedRole, at: chat.current })) { setDialog(null); notify('已应用角色设定。') }
        }}>从下一条使用</button></div>
    </Dialog>}
    {dialog === 'role-draft' && chat && <Dialog title="从旧对话整理角色" close={() => !extracting && setDialog(null)}>
      <p>仅使用此分支的部分问答。{bootstrap?.mode === 'live' ? '确认后，这些片段将发送给当前启用的模型提供商。' : '模拟模式只整理可复用的示例对白。'}整理完成后，可以核对并保存草稿。</p>
      <div className="actions"><button className="button" disabled={extracting} onClick={() => setDialog(null)}>取消</button>
        <button className="button primary" disabled={extracting || busy} onClick={async () => {
          setExtracting(true)
          try {
            const fields = await api('/chats/' + chat.id + '/character-draft', { method: 'POST', body: { id: crypto.randomUUID(), consent: true } })
            await openRoleEditor({ fields, target: { id: chat.id, current: chat.current } })
          } catch (error) { notify(error.message) } finally { setExtracting(false) }
        }}>{extracting ? '正在整理…' : '确认并整理'}</button></div>
    </Dialog>}
    {reminder && !dialog && <Dialog title={reminder === 'duration' ? '聊了两个小时，休息一下？' : '你正在与 AI 角色互动'} close={() => setReminder(null)}>
      <p>{reminder === 'duration' ? '关掉页面后，可以从历史记录回来。' : '如果你觉得很难独自面对当下的感受，可以联系一位信任的人。也可以随时结束本次角色互动。'}</p>
      <div className="actions"><button className="button" onClick={() => setReminder(null)}>我知道了</button>
        <button className="button primary" onClick={() => {
          setReminder(null)
          const target = pending.current?.chat || id
          if (target) api('/chats/' + target + '/stop', { method: 'POST' }).catch(() => {})
          go('new')
        }}>结束本次互动</button></div>
    </Dialog>}
    {toast && <div className="toast" role="status">{toast}<IconButton icon={X} label="关闭提示" onClick={() => setToast('')} /></div>}
  </div>
}
