import React, { useEffect, useId, useRef, useState } from 'react'
import { ArrowDownToLine, Archive, Check, ChevronRight, CircleAlert, Eye, Fingerprint, LoaderCircle, Monitor, Moon, Save, Shield, Sun, UserRound, X } from 'lucide-react'
import { api, asBase64 } from './api.mjs'
import { MyWallet } from './Billing.jsx'
import { IconButton } from './Chat.jsx'
import { coverBase64Limit } from '../shared/cover-image.mjs'
import { CoverPicker, RolePicture, coverPreview, coverURL, readCover, roleImage } from './RoleImages.jsx'

export function Dialog({ title, children, close, className }) {
  const node = useRef()
  const titleId = useId()
  useEffect(() => { node.current.showModal() }, [])
  return <dialog ref={node} className={className} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); close() }} onClick={event => { if (event.target === node.current) close() }}>
    <div className="dialog-body">
      <div className="dialog-head"><h2 id={titleId}>{title}</h2><IconButton icon={X} label="关闭" onClick={close} /></div>
      {children}
    </div>
  </dialog>
}

export function StoryCoverDialog({ story, close, saved }) {
  const [cover, setCover] = useState(undefined)
  const [reading, setReading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event) {
    event.preventDefault()
    if (cover === undefined || reading || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await api('/chats/' + story.id + '/cover', { method: 'PUT', body: { cover } })
      saved(story.id, result.coverVersion)
    } catch (problem) { setError(problem.message) }
    finally { setBusy(false) }
  }
  return <Dialog title="故事封面" close={() => { if (!busy && !reading) close() }}>
    <p className="cover-story-name">{story.title}</p>
    <form className="stack" onSubmit={submit}>
      <CoverPicker current={coverURL('story', story)} value={cover} onChange={setCover} reading={reading}
        onReading={setReading} disabled={busy} label="自定义封面" wide />
      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="actions"><button type="submit" className="button primary" disabled={reading || busy || cover === undefined}>
        {busy ? '正在保存…' : '保存封面'}</button></div>
    </form>
  </Dialog>
}

const blankCard = { name: '', description: '', relationship: '', nickname: '', identity: '', voice: '',
  opening: '', examples: '', background: '', boundaries: '', color: 'plum', intimate: false }
const advancedRoleFields = [
  ['nickname', '角色怎么称呼我', 60], ['identity', '我在故事中的身份', 400],
  ['voice', '说话方式', 1000], ['background', '剧情背景', 3000], ['boundaries', '互动边界', 1200],
]
const exampleLimit = 2200
const exampleSeparator = '\n\n示例对白\n'

function readExamplePair(text) {
  const pair = /^用户：([\s\S]+?)\n角色：([\s\S]+)$/.exec(text)
  if (pair && !/\n(?:用户|角色)：/.test(pair[1]) && !/\n(?:用户|角色)：/.test(pair[2])) {
    return { user: pair[1], role: pair[2] }
  }
  const single = /^(用户|角色)：([\s\S]+)$/.exec(text)
  if (single && !/\n(?:用户|角色)：/.test(single[2])) {
    return { user: single[1] === '用户' ? single[2] : '', role: single[1] === '角色' ? single[2] : '' }
  }
}

function roleExamples(text) {
  const separator = text.lastIndexOf(exampleSeparator)
  const pair = readExamplePair(separator < 0 ? text : text.slice(separator + exampleSeparator.length))
  if (pair) return { ...pair, existing: separator < 0 ? '' : text.slice(0, separator) }
  return { user: '', role: '', existing: text }
}

export async function readRoleCard(file) {
  if (file.size > coverBase64Limit + 65536) throw new Error('角色卡文件过大。')
  let data
  try { data = JSON.parse(await file.text()) }
  catch (error) {
    if (error instanceof SyntaxError) throw new Error('角色卡 JSON 无法读取。')
    throw error
  }
  if (data?.format !== 'deeprechat-character' || data.version !== 1 ||
    typeof data.character?.name !== 'string' || typeof data.character?.description !== 'string') throw new Error('这不是可识别的角色卡。')
  const fields = Object.fromEntries(Object.entries(blankCard).filter(([key, value]) => typeof data.character[key] === typeof value)
    .map(([key]) => [key, data.character[key]]))
  const cover = typeof data.cover === 'string' && data.cover.length <= coverBase64Limit ? data.cover : undefined
  return { fields, cover }
}

export async function readRoleCover(card, includePreset = false) {
  const src = includePreset ? roleImage(card) : coverURL('role', card)
  if (!src) return
  const response = await fetch(src)
  if (!response.ok) throw new Error('封面暂时无法读取，请重试。')
  const image = await response.blob()
  return card.coverVersion ? asBase64(image) : readCover(image)
}

export async function downloadRoleCard(card) {
  const character = Object.fromEntries(Object.keys(blankCard).map(key => [key, card[key]]))
  const cover = await readRoleCover(card)
  const file = new Blob([JSON.stringify({ format: 'deeprechat-character', version: 1, character, cover }, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = 'deeprechat-character.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function RoleEditor({ editor: { fields, editing, target: storyTarget, cover: initialCover }, intimate, saved, close }) {
  const [draft, setDraft] = useState(() => ({ ...blankCard, ...fields }))
  const [lines, setLines] = useState(() => roleExamples(draft.examples))
  const [tab, setTab] = useState('profile')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState(false)
  const [error, setError] = useState('')
  const [cover, setCover] = useState(initialCover)
  const [readingCover, setReadingCover] = useState(false)
  const nameInput = useRef()
  const descriptionInput = useRef()
  const avatar = coverPreview(cover, roleImage(draft))
  const userLine = lines.user.trim()
  const roleLine = lines.role.trim()
  const pair = [userLine && '用户：' + userLine, roleLine && '角色：' + roleLine].filter(Boolean).join('\n')
  const examples = [lines.existing.trim(), pair].filter(Boolean).join(exampleSeparator)
  const selectTab = next => { setTab(next); setPreview(false); setError('') }
  const save = async event => {
    event.preventDefault()
    if (busy || readingCover) return
    if (!draft.name.trim() || !draft.description.trim()) {
      selectTab('profile')
      const field = !draft.name.trim() ? nameInput : descriptionInput
      setError(field === nameInput ? '请输入角色名。' : '请填写人物背景。')
      requestAnimationFrame(() => field.current?.focus())
      return
    }
    if (examples.length > exampleLimit) {
      selectTab('writing')
      setError('示例对白合计最多 2200 字，请删减后再保存。')
      return
    }
    setBusy(true)
    setError('')
    try {
      const role = await api(editing ? '/characters/' + editing : '/characters', {
        method: editing ? 'PATCH' : 'POST', body: { ...draft, examples, cover },
      })
      await saved(role, storyTarget)
    } catch (problem) { setError(problem.message) }
    finally { setBusy(false) }
  }
  const update = (key, value) => setDraft(previous => ({ ...previous, [key]: value }))
  const updateLine = (key, value) => setLines(previous => ({ ...previous, [key]: value }))
  return <Dialog className="role-editor" title={storyTarget ? '确认续聊的人设' : editing ? '编辑角色卡' : '创建角色卡'}
    close={() => { if (!busy && !readingCover) close() }}>
    <form className="character-form" onSubmit={save} noValidate>
      <div className="role-editor-nav" role="group" aria-label="角色卡编辑区">
        <button type="button" disabled={busy || readingCover} aria-pressed={!preview && tab === 'profile'} onClick={() => selectTab('profile')}>人物资料</button>
        <button type="button" disabled={busy || readingCover} aria-pressed={!preview && tab === 'writing'} onClick={() => selectTab('writing')}>开场与对白</button>
      </div>
      {preview ? <section className="role-opening-preview" aria-label="开场预览">
        <header><RolePicture role={draft} src={avatar} loading="eager" />
          <div><h3>{draft.name.trim() || '未命名角色'}</h3>{draft.relationship.trim() && <p>{draft.relationship}</p>}</div>
        </header>
        {(draft.opening.trim() || userLine || roleLine || lines.existing.trim()) ? <div className="role-preview-thread">
          {draft.opening.trim() && <div className="role-preview-reply"><RolePicture role={draft} src={avatar} /><p>{draft.opening}</p></div>}
          {userLine && <p className="role-preview-user">{userLine}</p>}
          {(roleLine || lines.existing.trim()) && <div className="role-preview-reply"><RolePicture role={draft} src={avatar} /><p>{roleLine || lines.existing}</p></div>}
        </div> : <p className="muted">填写开场白或示例对白后，可以在这里预览。</p>}
        <small>预览 · 按你填写的内容展示</small>
      </section> : tab === 'profile' ? <div className="role-editor-fields">
        <CoverPicker label="角色头像" current={roleImage(draft)} value={cover} onChange={setCover}
          reading={readingCover} onReading={setReadingCover} disabled={busy} />
        {!avatar && <fieldset className="color-field"><legend>默认头像颜色</legend>{['plum', 'fern', 'ember', 'indigo'].map((color, i) =>
          <button type="button" key={color} aria-pressed={draft.color === color} aria-label={['主题蓝', '松绿', '陶橙', '靛蓝'][i]}
            className={'color-button ' + color} onClick={() => update('color', color)}>{draft.color === color && <Check size={14} />}</button>)}</fieldset>}
        <div className="role-profile-names">
          <label>角色名<input ref={nameInput} required value={draft.name} placeholder="例如，阮青" onChange={e => update('name', e.target.value)} maxLength={48} /></label>
          <label>与你的关系<input value={draft.relationship} placeholder="例如，多年未见的旧友" onChange={e => update('relationship', e.target.value)} maxLength={300} /></label>
        </div>
        <label>人物背景<textarea ref={descriptionInput} aria-label="人物背景" required rows={4} maxLength={10000} value={draft.description}
          onChange={e => update('description', e.target.value)} placeholder="这个角色是谁？你们有过怎样的故事？也可以粘贴已有的人设。" /></label>
        <details className="optional-fields"><summary>更多设定</summary>
          <div className="optional-grid">{advancedRoleFields.map(([key, label, max]) => <label key={key}>{label}
            {max <= 400 ? <input value={draft[key]} maxLength={max} onChange={e => update(key, e.target.value)} />
              : <textarea value={draft[key]} maxLength={max} rows={3} onChange={e => update(key, e.target.value)} />}
          </label>)}</div>
          <label className="check-label"><input type="checkbox" disabled={!intimate} checked={draft.intimate} onChange={e => update('intimate', e.target.checked)} />虚拟亲密角色
            {!intimate && <small>需完成成年资格核验</small>}</label>
        </details>
      </div> : <div className="role-editor-fields">
        <label>开场白<textarea aria-label="开场白" rows={4} maxLength={1600} value={draft.opening}
          onChange={e => update('opening', e.target.value)} placeholder="第一次见面时，角色会说什么？" /></label>
        <fieldset className="role-example-fields">
          <legend>示例对白</legend>
          <label>用户示例<textarea aria-label="用户示例" rows={2} maxLength={exampleLimit} value={lines.user} onChange={e => updateLine('user', e.target.value)}
            placeholder="例如，外面的雨一直没停。" /></label>
          <label>角色示例回应<textarea aria-label="角色示例回应" rows={2} maxLength={exampleLimit} value={lines.role} onChange={e => updateLine('role', e.target.value)}
            placeholder="例如，那就再坐一会儿。我去给你倒杯热茶。" /></label>
          {!!draft.examples && !!roleExamples(draft.examples).existing && <label>原有示例对白<textarea aria-label="原有示例对白" rows={3} maxLength={exampleLimit}
            value={lines.existing} onChange={e => updateLine('existing', e.target.value)} /></label>}
        </fieldset>
      </div>}
      {error && <div className="inline-error" role="alert">{error}</div>}
      {(editing || storyTarget) && <p className="muted small-text">{storyTarget ? '保存后应用到当前分支。' : '已有故事可从对话标题菜单的「故事角色版本」应用新设定。'}</p>}
      <div className="role-editor-actions">
        <button type="button" className="button" disabled={busy || readingCover} onClick={() => setPreview(!preview)}><Eye size={16} />{preview ? '返回编辑' : '预览开场'}</button>
        <div className="actions">
          <button type="button" className="button" disabled={busy || readingCover} onClick={close}>取消</button>
          <button type="submit" className="button primary" disabled={busy || readingCover}><Save size={16} />{busy ? '保存中' : storyTarget ? '保存并用于本故事' : '保存角色'}</button>
        </div>
      </div>
    </form>
  </Dialog>
}

function ModelSettings({ bootstrap, busy, run, updateModel, notify }) {
  const active = bootstrap.source === 'platform' && bootstrap.platformModel !== 'deepseek-flash' ? 'platform' : bootstrap.provider ?? 'deepseek'
  const [type, setType] = useState(active === 'compatible' ? active : 'deepseek')
  const [key, setKey] = useState('')
  const settings = bootstrap.connections ?? {}
  const [baseURL, setBaseURL] = useState(settings.compatible?.baseURL ?? '')
  const [model, setModel] = useState(settings.compatible?.model ?? '')
  const [allowPlainHttp, setAllowPlainHttp] = useState(false)
  const plainHttp = /^http:\/\//i.test(baseURL.trim())
  const compatible = type === 'compatible'
  const saved = compatible ? !!settings.compatible : !!settings.deepseek
  const available = saved || (!compatible && settings.platform && bootstrap.platformModel === 'deepseek-flash')
  const current = type === active
  const owner = bootstrap.account?.id
  const valid = owner && key.trim() && (!compatible || (baseURL.trim() && model.trim() && (!plainHttp || allowPlainHttp)))
  const submit = (method, body, message) => run(async () => {
    const status = await api('/model-connection' + (method === 'DELETE' ? '?provider=' + type : ''), { method, body })
    setKey('')
    setAllowPlainHttp(false)
    updateModel(status, owner)
    if (method === 'DELETE' && compatible) { setBaseURL(''); setModel('') }
    notify(message)
  })
  return <div className="settings-body model-settings">
    {settings.platform && (bootstrap.account?.username || bootstrap.account?.email) && <div className="setting-row"><div><h2>本站额度</h2><p>{bootstrap.platformModel}</p></div>
      {bootstrap.source === 'platform' ? <span className="connection-status connected"><i/>使用中</span> : <button className="button small" disabled={busy}
        onClick={() => submit('PATCH',{provider:'platform'},'已切换到本站额度。')}>使用本站额度</button>}</div>}
    <div className="provider-tabs" aria-label="API 提供方">
      <button type="button" aria-pressed={!compatible} disabled={busy} onClick={() => { setType('deepseek'); setKey('') }}>官方 DeepSeek</button>
      <button type="button" aria-pressed={compatible} disabled={busy} onClick={() => { setType('compatible'); setKey('') }}>第三方兼容</button>
    </div>
    <div className="setting-row">
      <div><h2>{compatible ? 'OpenAI 兼容 API' : 'DeepSeek API'}</h2>
        <p>{compatible ? (settings.compatible?.thinking ? '已保存的线路支持深度思考、图片和纯文本附件。' : '支持流式文字对话、角色卡和纯文本附件。') + '文档解析、智能搜索和语音可使用官方 DeepSeek。'
          : '模型使用 deepseek-flash，支持深度思考、联网搜索和文件问答。'}</p></div>
      <span role="status" className={'connection-status' + (current && available ? ' connected' : '')}>
        <i />{available ? current ? '使用中' : '已配置' : '未连接'}
      </span>
    </div>
    <form className="stack account-form" onSubmit={event => {
      event.preventDefault()
      if (!valid || busy) return
      submit('PUT', { provider: type, key: key.trim(), ...(compatible && { baseURL: baseURL.trim(), model: model.trim(), allowPlainHttp: plainHttp && allowPlainHttp }) },
        compatible ? '已连接第三方 API。' : '已连接官方 DeepSeek。')
    }}>
      {compatible && <>
        <label>Base URL<input type="url" required value={baseURL} onChange={event => { setBaseURL(event.target.value); setAllowPlainHttp(false) }}
          disabled={busy || !owner} maxLength={500} autoComplete="off" spellCheck={false} placeholder="https://api.example.com/v1" /></label>
        {plainHttp && <label className="check-label plain-http-confirm">
          <input type="checkbox" checked={allowPlainHttp} onChange={event => setAllowPlainHttp(event.target.checked)} disabled={busy || !owner} />
          <span>我确认使用 HTTP。DeepRechat 到该服务商之间的 Key 和聊天内容会以明文传输。</span>
        </label>}
        <label>模型名<input type="text" required value={model} onChange={event => setModel(event.target.value)}
          disabled={busy || !owner} maxLength={200} autoComplete="off" spellCheck={false} placeholder="填写提供商给出的模型 ID" /></label>
      </>}
      <label>API Key<input type="password" required value={key} onChange={event => setKey(event.target.value)}
        minLength={8} maxLength={512} autoComplete="off" spellCheck={false} autoCapitalize="off"
        disabled={busy || !owner} placeholder={saved ? '输入新 Key 可以更换' : '输入你的 API Key'}
        aria-describedby="model-key-note" /></label>
      <p id="model-key-note" className="muted small-text">{!owner ? '请先登录再配置 API Key。' : compatible
        ? '验证会向该地址发送一条简短测试消息。连接后，聊天所需上下文会发送给该提供商，费用按其规则计算。Key 加密保存在当前账号。'
        : '验证只读取模型列表。Key 加密保存在当前账号，生成费用由 DeepSeek 开放平台计费。'}</p>
      <div className="model-actions">
        {!compatible && <a className="text-button" href="https://platform.deepseek.com/api_keys" target="_blank" rel="noreferrer">获取 API Key<ChevronRight size={14} /></a>}
        {!current && available && <button type="button" className="button" disabled={busy || !owner}
          onClick={() => submit('PATCH', { provider: type }, compatible ? '已切换到第三方 API。' : '已切换到官方 DeepSeek。')}>切换到此接口</button>}
        <button className="button primary" disabled={busy || !valid}>{busy ? '正在处理…' : saved ? '验证并更换' : '验证并连接'}</button>
      </div>
    </form>
    {saved && <div className="setting-row">
      <div><h2>移除已保存的 Key</h2><p>移除{compatible ? '第三方' : '官方 DeepSeek'} Key 后仍可查看历史对话。</p></div>
      <button className="button small" disabled={busy} onClick={() => submit('DELETE', undefined, '已从当前账号移除。')}>移除 Key</button>
    </div>}
  </div>
}

const settingsSections = [
  ['display', '通用设置'], ['account', '账号管理'], ['data', '数据管理'], ['service', '服务协议'], ['api', 'API 接入'],
]

const themes = [
  ['light', '浅色', Sun], ['dark', '深色', Moon], ['system', '跟随系统', Monitor],
]

export function Settings({ bootstrap, quota, onAccount, theme, setTheme, voice, setVoice, voiceInput, setVoiceInput, refresh, onDataDeleted, notify, initialTab, updateModel, navigate, manageRoles, close }) {
  const account = bootstrap.account
  const [tab, setTab] = useState(initialTab)
  const [action, setAction] = useState('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [restore, setRestore] = useState(null)
  const restoreInput = useRef()
  const [category, setCategory] = useState('bug')
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { setTab(initialTab); setError('') }, [initialTab])
  const run = async task => {
    setBusy(true); setError('')
    try { await task() } catch (error) { setError(error.message) } finally { setBusy(false) }
  }
  const help = initialTab === 'help'
  return <Dialog title={help ? '帮助与反馈' : '系统设置'} className={help ? 'support-dialog' : 'settings-dialog'} close={close}>
    <div className="settings-layout">
    {!help && <nav className="settings-tabs" aria-label="设置栏目">{settingsSections.map(([key, label]) =>
      <button type="button" key={key} aria-current={key === tab ? 'true' : undefined} disabled={busy}
        onClick={() => { setTab(key); setError(''); setConfirmation(''); setConfirmDelete(false) }}>{label}</button>)}</nav>}
    <div className="settings-panel" key={tab}>
    {error && <div className="inline-error" role="alert">{error}</div>}
    {tab === 'account' && <div className="settings-body">
      <div className="setting-row"><div><h2><Fingerprint size={18} />{account?.username || account?.email || (account ? '浏览器试用账号' : '尚未登录')}</h2>
        <p>{account?.email || account?.username ? '在其他设备登录同一账号即可查看对话。' : '注册可以把当前浏览器中的试用对话保存在账号里。'}</p></div>
        {account && <button className="button small" disabled={busy} onClick={() => run(async () => { await api('/auth/logout', { method: 'POST' }); await onAccount() })}>退出登录</button>}
      </div>
      {!account?.email && !account?.username && <form className="stack account-form" onSubmit={e => {
        e.preventDefault()
        run(async () => {
          if (action === 'login' && account && !window.confirm('登录现有账号后，当前试用对话不会合并。可以先到「数据管理」下载备份。继续登录？')) return
          await api('/auth/' + action, { method: 'POST', body: { identifier:email, password } })
          setPassword('')
          await onAccount()
          notify(action === 'register' ? '账号已注册。' : '已登录。')
        })
      }}>
        <label>用户名或邮箱<input type="text" placeholder="用户名可用 3 至 32 位字母、数字或下划线" required value={email} autoComplete="username" onChange={e => setEmail(e.target.value)} /></label>
        <label>密码<input type="password" required minLength={8} maxLength={128} value={password}
          autoComplete={action === 'register' ? 'new-password' : 'current-password'} onChange={e => setPassword(e.target.value)} placeholder="至少 8 个字符" /></label>
        <div className="actions"><button type="button" className="text-button" onClick={() => setAction(action === 'register' ? 'login' : 'register')}>
          {action === 'register' ? '已有账号，去登录' : '注册并领取赠额'}</button><button className="button primary" disabled={busy}>{action === 'register' ? '注册' : '登录'}</button></div>
      </form>}
      {bootstrap.source === 'personal' && <div className="setting-row"><div><h2>{bootstrap.provider === 'compatible' ? '第三方 API 用量' : 'DeepSeek API 用量'}</h2><p>{bootstrap.provider === 'compatible'
        ? '当前使用第三方 Key，费用由对应提供商计算。' : '当前使用个人 Key，费用从你的 DeepSeek 开放平台余额扣除。'}</p></div></div>}
      {(account?.username || account?.email) && quota?.wallet && <MyWallet key={account.id} wallet={quota.wallet} bootstrap={bootstrap}/>}
    </div>}
    {tab === 'api' && <ModelSettings key={account?.id ?? 'signed-out'} bootstrap={bootstrap} busy={busy} run={run} updateModel={updateModel} notify={notify} />}
    {tab === 'display' && <div className="settings-body">
      <div className="theme-setting">
        <h2 id="settings-theme-label">主题</h2>
        <div className="theme-options" role="group" aria-labelledby="settings-theme-label">
          {themes.map(([key, label, Icon]) => <button type="button" key={key} aria-pressed={theme === key}
            onClick={() => setTheme(key)}><Icon size={17} />{label}</button>)}
        </div>
      </div>
      <div className="setting-row"><div><h2>语言</h2></div><span className="muted">简体中文</span></div>
      <div className="setting-row"><div><h2>语音输入</h2><p>在输入栏显示麦克风。需要官方 DeepSeek API。</p></div>
        <input type="checkbox" role="switch" aria-label="显示语音输入" checked={voiceInput} onChange={event => setVoiceInput(event.target.checked)} /></div>
      <div className="setting-row"><div><h2>朗读音色</h2></div>
        <select aria-label="朗读音色" value={voice} onChange={event => setVoice(event.target.value)}>
          <option value="stella">海星</option><option value="tide">暗潮</option>
        </select></div>
      <div className="setting-row"><div><h2>我的角色</h2></div>
        <button type="button" className="button small" onClick={manageRoles}>管理</button></div>
    </div>}
    {tab === 'data' && <div className="settings-body">
      <div className="setting-row"><div><h2>导出所有历史对话</h2><p>备份还包含角色版本、摘要和已保存的附件。</p></div>
        {account ? <a className="button small" href="/api/export" download><ArrowDownToLine size={16} />导出</a> : <small>请先登录</small>}</div>
      <div className="setting-row"><div><h2>导入 DeepSeek 历史</h2><p>选择官方导出的 ZIP，将需要的对话追加到本站。</p></div>
        <button type="button" className="button small" onClick={() => navigate('import')}>导入</button></div>
      {account && <div className="setting-row"><div><h2>从本站备份恢复</h2><p>把 JSON 备份中的会话、角色和现有附件追加到这个账号。</p></div>
        <input type="file" hidden ref={restoreInput} accept=".json,application/json" onChange={async event => {
          const file = event.target.files[0]
          event.target.value = ''
          if (!file) return
          try {
            if (file.size > 29 * 1024 * 1024) throw new Error('备份最大 29 MB，请使用分段导出的备份。')
            const payload = await file.text()
            const preview = JSON.parse(payload)
            if (!['deeprechat-backup', 'xuyu-backup'].includes(preview.format) || preview.version !== 1 ||
              !Array.isArray(preview.conversations) || !Array.isArray(preview.characters)) throw new Error('请选择本站导出的第 1 版 JSON。')
            setRestore({ payload, count: preview.conversations.length, cards: preview.characters.length })
          } catch (error) { setError(error instanceof SyntaxError ? '无法读取此 JSON 文件。' : error.message) }
        }} />
        <button className="button small" disabled={busy} onClick={() => restoreInput.current.click()}>选择备份</button></div>}
      {restore && <div className="system-note">
        <p>准备恢复 {restore.count} 段对话、{restore.cards} 张角色卡，将作为新资料追加保存。</p>
        <div className="actions"><button className="button small" disabled={busy} onClick={() => setRestore(null)}>取消</button>
          <button className="button primary small" disabled={busy} onClick={() => run(async () => {
            const result = await api('/restore', { method: 'POST', body: { payload: restore.payload } })
            setRestore(null)
            await refresh()
            notify(result.repeated ? '这份备份已经恢复。' : '备份资料已恢复。')
          })}>确认恢复</button></div>
      </div>}
      <div className="setting-row"><div><h2>数据保存与模型处理</h2><p>对话、角色和附件保存在本站。开启真实模型后，每次生成会把必要上下文发给当前启用的模型提供商。解析 ZIP 时只在当前浏览器读取。</p></div></div>
      {account && <div className="setting-row"><div><h2>删除对话与角色</h2><p>删除本站中的会话、角色、附件与记忆。</p></div>
        <button type="button" className="button small danger" aria-expanded={confirmDelete} disabled={busy}
          onClick={() => { setConfirmDelete(!confirmDelete); setConfirmation('') }}>删除</button></div>}
      {account && confirmDelete && <form className="stack system-note" onSubmit={e => { e.preventDefault(); run(async () => {
        await api('/data', { method: 'DELETE', body: { confirmation } })
        setConfirmation(''); setConfirmDelete(false); await onDataDeleted(); notify('对话、角色及附件已删除。')
      }) }}>
        <p className="muted">此操作无法从界面恢复。</p>
        <label>输入「删除」确认<input value={confirmation} onChange={e => setConfirmation(e.target.value)} /></label>
        <div className="actions"><button className="button danger" disabled={busy || confirmation !== '删除'}>永久删除这些资料</button></div>
      </form>}
    </div>}
    {tab === 'service' && <div className="settings-body">
      <div className="setting-row"><div><h2>DeepSeek 开放平台服务协议</h2><p>适用于使用 DeepSeek API 的请求。</p></div>
        <a className="button small" href="https://cdn.deepseek.com/policies/zh-CN/deepseek-open-platform-terms-of-service.html" target="_blank" rel="noreferrer">查看</a></div>
      <div className="setting-row"><div><h2>DeepSeek 隐私政策</h2><p>查看模型提供方的数据处理规则。</p></div>
        <a className="button small" href="https://cdn.deepseek.com/policies/zh-CN/deepseek-privacy-policy.html" target="_blank" rel="noreferrer">查看</a></div>
    </div>}
    {tab === 'help' && <div className="settings-body"><form className="stack" onSubmit={e => {
      e.preventDefault()
      run(async () => {
        await api('/feedback', { method: 'POST', body: { category, message: feedback } })
        setFeedback(''); notify('反馈已记录。')
      })
    }}>
      <label>反馈类型<select value={category} onChange={e => setCategory(e.target.value)}><option value="bug">功能问题</option><option value="safety">内容投诉</option><option value="appeal">账号或资格申诉</option><option value="other">其他</option></select></label>
      <label>描述问题<textarea rows={5} required minLength={5} maxLength={2000} value={feedback} onChange={e => setFeedback(e.target.value)} /></label>
      <div className="actions">
        <a className="text-button" href="https://static.deepseek.com/faq/index.html" target="_blank" rel="noreferrer">DeepSeek 常见问题</a>
        <button className="button primary" disabled={!account || busy || feedback.trim().length < 5}>提交反馈</button>
      </div>
      {!account && <p className="muted">登录后可提交 DeepRechat 反馈。</p>}
    </form></div>}
    </div>
    </div>
  </Dialog>
}
