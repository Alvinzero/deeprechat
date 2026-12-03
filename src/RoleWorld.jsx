import React, { useRef, useState } from 'react'
import { ArrowDownToLine, ArrowRight, BookOpen, ChevronRight, Compass, Ellipsis, Heart, ImagePlus, Plus, Search, SlidersHorizontal, X } from 'lucide-react'
import { presetRoles } from '../shared/preset-roles.mjs'
import { api } from './api.mjs'
import { IconButton } from './Chat.jsx'
import { downloadRoleCard, readRoleCard, readRoleCover } from './Pages.jsx'
import { RolePicture, coverURL, roleImage } from './RoleImages.jsx'
import sky from './assets/roles/universe-sky.webp'
import skyline from './assets/roles/universe-story.webp'

export const storyPreset = id => presetRoles.find(role => role.id === id && role.story)
const utilityIds = new Set(presetRoles.filter(role => !role.story).map(role => role.id))
export const roleStories = chats => chats.filter(chat => chat.cardId && !utilityIds.has(chat.cardId))

const dateLabel = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric' })

export function StoryHome({ stories, cards, open, discover, importHistory, manage, editCover }) {
  const [latest, ...older] = stories
  const findRole = story => cards.find(card => card.id === story.cardId) ?? storyPreset(story.cardId) ?? { name: story.persona }
  return <section className="story-home">
    <header className="story-world-intro">
      <img src={sky} alt="" className="story-world-sky" />
      <div><h1>角色宇宙</h1><p>与喜欢的角色开启故事，或继续上一次的陪伴。</p></div>
    </header>
    <section className="story-cover" aria-label={latest ? '最近的故事' : '开始故事'}>
      <img key={latest?.coverVersion ?? 'default'} className="story-cover-art" src={coverURL('story', latest) || skyline} alt=""
        onError={event => { if (event.currentTarget.getAttribute('src') !== skyline) event.currentTarget.src = skyline }} />
      <div className="story-cover-copy"><span className="story-cover-icon"><BookOpen size={23} aria-hidden="true" /></span><div>
        <h2>{latest ? latest.title : '你的第一段故事'}</h2>
        <p>{latest ? [latest.persona, dateLabel.format(new Date(latest.updated))].filter(Boolean).join(' · ') : '挑一个想聊下去的人。'}</p>
      </div></div>
      <button type="button" className="button primary story-resume" onClick={latest ? () => open(latest.id) : discover}>
        {latest ? '继续上次故事' : '发现角色'}<ArrowRight size={16} />
      </button>
      {latest && <IconButton icon={ImagePlus} label="更换故事封面" className="icon-button story-cover-edit" onClick={() => editCover(latest)} />}
    </section>
    {older.length > 0 && <section className="story-recent">
      <h2>我的故事</h2>
      <ul>{older.map(story => <li key={story.id}>
        <button className="story-row-open" type="button" onClick={() => open(story.id)}>
          <RolePicture role={findRole(story)} src={coverURL('story', story) || roleImage(findRole(story))} />
          <span><strong>{story.title}</strong><small>{story.persona} · {dateLabel.format(new Date(story.updated))}</small></span>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
        <IconButton icon={ImagePlus} label={'更换' + story.title + '的封面'} onClick={() => editCover(story)} />
      </li>)}</ul>
    </section>}
    <div className="story-home-actions">
      {latest && <button className="button explore-stories" onClick={discover}><Compass size={17} />发现角色</button>}
      <button className="button" onClick={importHistory}><ArrowDownToLine size={16} />导入旧对话</button>
      <button className="button" onClick={manage}><SlidersHorizontal size={16} />管理我的角色</button>
    </div>
  </section>
}

export function RoleCatalogue({ cards, stories, current, intimate, launch, view, setView, openEditor, refresh, notify, favorites, onFavorite, close, inline }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const [pending, setPending] = useState(null)
  const [showArchived, setShowArchived] = useState(false)
  const [menu, setMenu] = useState(null)
  const roleFile = useRef(null)
  const canShow = role => !role.archived && (!role.intimate || intimate)
  const defaults = presetRoles.filter(role => role.story && canShow(role))
  const privateRoles = cards.filter(canShow)
  const mine = view === '我的角色'
  const archived = cards.filter(role => role.archived && (!role.intimate || intimate))
  const showingArchived = showArchived && archived.length > 0
  const all = view === '发现' ? defaults : mine ? (showingArchived ? archived : privateRoles)
    : [...defaults, ...privateRoles].filter(role => favorites.includes(role.id))
  const kinds = [...new Set(defaults.map(role => role.story.genre))]
  const keyword = query.trim().toLocaleLowerCase()
  const matchesKeyword = role =>
    [role.name, role.label, role.relationship, role.story?.scene, role.story?.genre, role.description]
      .some(value => value?.toLocaleLowerCase().includes(keyword))
  const shown = all.filter(role => (view !== '发现' || !filter || role.story.genre === filter) && matchesKeyword(role))
  const recommended = mine && !showingArchived ? defaults.filter(matchesKeyword) : []
  const start = async (role, resume) => {
    setPending(role.id)
    try { await launch(role.id, resume) }
    finally { setPending(null) }
  }
  const featured = view === '发现' && !inline && !keyword && !filter ? shown[0] : null
  const selectTab = tab => { setView(tab); setMenu(null); setShowArchived(false) }
  async function importCard(file) {
    if (!file) return
    try { await openEditor(await readRoleCard(file)) }
    catch (error) { notify(error.message) }
  }
  async function runCardAction(action) {
    setMenu(null)
    try { await action() }
    catch (error) { notify(error.message) }
  }
  const renderCard = (role, { feature = false, managed = false } = {}) => {
    const hasStory = stories.some(story => story.cardId === role.id)
    const selected = current === role.id
    const favorite = favorites.includes(role.id)
    const roleType = role.story?.genre || '自建'
    return <article key={role.id} className={`role-discovery ${role.color}${feature ? ' featured' : ''}${selected ? ' selected' : ''}`}>
      <RolePicture role={role} className="role-card-portrait" loading={feature ? 'eager' : 'lazy'} />
      <small className="role-card-kind">{roleType}</small>
      {!role.archived && <IconButton icon={Heart} className="icon-button favorite-role" label={favorite ? '取消收藏' + role.name : '收藏' + role.name}
        aria-pressed={favorite} onClick={() => onFavorite(role.id, !favorite)} />}
      <div className="role-card-content">
        <div className="role-discovery-head"><h3>{role.name}</h3><small>{role.story?.scene || '自建角色'}{selected && ' · 当前角色'}</small></div>
        <p>{role.relationship || role.description}</p>
        {feature && role.story?.sample && <blockquote>「{role.story.sample}」</blockquote>}
        <div className="role-discovery-actions">
          {!role.archived && <button type="button" className={'button small role-card-open' + (feature ? ' primary' : '')} disabled={!!pending} onClick={() => start(role, true)}>
            {pending === role.id ? '正在打开…' : hasStory ? '继续故事' : '开始故事'}<ArrowRight size={14} />
          </button>}
          {!role.archived && hasStory && <button className="text-button" disabled={!!pending} type="button" onClick={() => start(role, false)}>开新故事</button>}
          {managed && <button type="button" className="text-button" aria-label={'编辑角色 ' + role.name}
            onClick={() => openEditor({ fields: role, editing: role.id })}>编辑</button>}
          {managed && <div className="relative role-options" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setMenu(null) }}
            onKeyDown={event => { if (event.key === 'Escape' && menu === role.id) { event.preventDefault(); event.currentTarget.querySelector('button')?.focus(); setMenu(null) } }}>
            <IconButton icon={Ellipsis} label={role.name + '的选项'} aria-expanded={menu === role.id} onClick={() => setMenu(menu === role.id ? null : role.id)} />
            {menu === role.id && <div className="popover right">
              <button onClick={() => runCardAction(async () => openEditor({ fields: { ...role, name: role.name.slice(0, 43) + ' 副本' }, cover: await readRoleCover(role) }))}>复制角色</button>
              <button onClick={() => runCardAction(() => downloadRoleCard(role))}>下载角色卡</button>
              <button onClick={() => runCardAction(async () => {
                await api('/characters/' + role.id, { method: 'PATCH', body: { archived: !role.archived } })
                await refresh()
                notify(role.archived ? '角色已恢复。' : '角色已归档。')
              })}>{role.archived ? '恢复角色' : '归档角色'}</button>
            </div>}
          </div>}
        </div>
      </div>
    </article>
  }
  return <div className="role-catalogue">
    {close && <header className="role-catalogue-heading"><h2>{view === '收藏' ? '我的收藏' : '角色宇宙'}</h2><IconButton icon={X} label="收起角色目录" onClick={close} /></header>}
    <label className="role-search"><Search size={16} aria-hidden="true" /><input type="search" aria-label="搜索角色"
      placeholder="搜索名字、关系或场景" value={query} onChange={event => setQuery(event.target.value)} /></label>
    <div className="role-catalogue-tabs" aria-label="角色来源">
      {['发现', '我的角色', '收藏'].map(tab => <button key={tab} type="button" aria-pressed={view === tab} onClick={() => selectTab(tab)}>{tab}</button>)}
    </div>
    {view === '发现' && <div className="role-catalogue-filters" aria-label="故事类型">
      {['', ...kinds].map(kind => <button key={kind} type="button" className="chip" aria-pressed={filter === kind}
        onClick={() => setFilter(kind)}>{kind || '全部'}</button>)}
    </div>}
    {mine && <div className="catalogue-management">
      <input ref={roleFile} type="file" accept=".json,application/json" hidden onChange={event => { importCard(event.target.files[0]); event.target.value = '' }} />
      <button type="button" className="button primary small" onClick={() => openEditor({})}><Plus size={15} />创建角色</button>
      <button type="button" className="button small" onClick={() => roleFile.current.click()}>导入角色卡</button>
      {archived.length > 0 && <button type="button" className="text-button" aria-pressed={showingArchived} onClick={() => { setShowArchived(!showingArchived); setMenu(null) }}>
        {showingArchived ? '返回使用中' : '已归档'}
      </button>}
    </div>}
    {featured && <section className="role-feature"><h3>本期故事主角</h3>{renderCard(featured, { feature: true })}</section>}
    {(shown.length > 0 || !recommended.length) && <section className="role-grid-section" aria-label="角色列表">
      {shown.length > 0 && <div className="role-grid-heading"><h3>{view === '发现' ? '发现人设' : mine && showingArchived ? '已归档角色' : view}</h3><span>{shown.length} 位角色</span></div>}
      <div className="role-catalogue-list">{shown.map(role => renderCard(role, { managed: mine }))}</div>
      {!shown.length && <p className="role-catalogue-empty">{keyword ? '没有找到匹配的角色。' : view === '收藏' ? '你还没有收藏角色。' : '你还没有可用的角色。'}</p>}
    </section>}
    {recommended.length > 0 && <section className="role-grid-section" aria-label="推荐角色卡">
      <div className="role-grid-heading"><h3>推荐角色卡</h3></div>
      <div className="role-catalogue-list">{recommended.map(role => renderCard(role))}</div>
    </section>}
  </div>
}
