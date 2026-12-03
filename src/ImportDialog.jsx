import React, { useEffect, useMemo, useRef, useState } from 'react'
import { FileArchive, FileUp, LoaderCircle } from 'lucide-react'
import { limits } from '../shared/archive.mjs'
import { readTranscript, transcriptLimit } from '../shared/transcript.mjs'
import { Dialog } from './Pages.jsx'
import { api, asBase64 } from './api.mjs'

export default function ImportDialog({ cards, initialRole, close, onImported }) {
  const previousRole = cards.some(role => role.id === initialRole) ? initialRole : ''
  const [file, setFile] = useState(null)
  const [paste, setPaste] = useState('')
  const [destination, setDestination] = useState(previousRole ? 'role' : 'general')
  const [card, setCard] = useState(previousRole)
  const [reading, setReading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [rows, setRows] = useState(null)
  const [selection, setSelection] = useState(new Set())
  const [error, setError] = useState('')
  const [conflicts, setConflicts] = useState([])
  const [dragging, setDragging] = useState(false)
  const worker = useRef(null)
  const files = useRef(null)
  const sequence = useRef(0)
  const operation = useRef(null)
  const busy = reading || saving
  const zip = !!rows
  const pasted = paste.trim()
  const input = pasted || file?.text
  const jsonInput = !pasted && !!file?.json
  const { preview, parseError } = useMemo(() => {
    if (!input || zip) return {}
    try {
      const preview = readTranscript(input, jsonInput)
      if (new Blob([input]).size > (preview.backup ? 29 * 1024 * 1024 : transcriptLimit)) {
        throw new Error('文本或普通 JSON 最大 2 MB。')
      }
      return { preview }
    } catch (err) { return { parseError: err.message } }
  }, [input, zip, jsonInput])
  const restore = !!preview?.backup
  const selectedCard = destination === 'role' && cards.some(role => role.id === card) ? card : undefined

  useEffect(() => () => { sequence.current++; worker.current?.terminate() }, [])
  function resetSelection() { setConflicts([]); setError(''); operation.current = null }
  async function choose(value) {
    if (!value || saving) return
    const token = ++sequence.current
    worker.current?.terminate()
    setReading(false)
    resetSelection()
    setFile(null)
    setRows(null)
    setSelection(new Set())
    setPaste('')
    if (!/\.(zip|txt|md|markdown|json)$/i.test(value.name)) return setError('请选择 ZIP、TXT、Markdown 或 JSON。')
    const isZip = /\.zip$/i.test(value.name)
    const json = /\.json$/i.test(value.name)
    if (value.size > (isZip ? limits.zip : json ? 29 * 1024 * 1024 : transcriptLimit)) return setError('ZIP 最大 50 MB，文本最大 2 MB，本站 JSON 备份最大 29 MB。')
    setReading(true)
    if (isZip) {
      const task = new Worker(new URL('./import.worker.mjs', import.meta.url), { type: 'module' })
      worker.current = task
      const finish = (data, problem) => {
        task.terminate()
        if (token !== sequence.current) return
        setReading(false)
        if (problem) setError(problem)
        else {
          setFile({ name: value.name })
          setRows(data)
          setSelection(new Set(data.map(item => item.id)))
        }
      }
      task.onmessage = event => { if (!event.data.progress) finish(event.data.rows, event.data.error) }
      task.onerror = () => finish(null, '浏览器无法读取该归档。')
      task.postMessage(value)
    } else {
      try {
        const text = await value.text()
        if (token === sequence.current) setFile({ name: value.name, text, json })
      } catch { if (token === sequence.current) setError('无法读取所选文件。') }
      finally { if (token === sequence.current) setReading(false) }
    }
  }

  async function submit(conflict = 'ask') {
    if (busy || !restore && destination === 'role' && !selectedCard) return
    setSaving(true)
    setError('')
    operation.current ??= crypto.randomUUID()
    try {
      let result
      if (zip) {
        const picked = rows.filter(row => selection.has(row.id))
        const size = picked.reduce((sum, row) => sum + new Blob([JSON.stringify(row.raw)]).size +
          row.images.reduce((total, image) => total + image.blob.size, 0), 0)
        if (size > limits.selection) throw new Error('所选会话超过 50 MB，请分批导入。')
        const entries = await Promise.all(picked.map(async row => ({
          raw: row.raw, images: await Promise.all(row.images.map(async image => ({ path: image.path, data: await asBase64(image.blob) }))),
        })))
        result = await api('/imports', { method: 'POST', body: { id: operation.current, conflict, entries, card: selectedCard } })
      } else if (restore) result = await api('/restore', { method: 'POST', body: { payload: input } })
      else result = await api('/imports/transcript', { method: 'POST', body: { id: operation.current, card: selectedCard,
        title: pasted ? undefined : file?.name.replace(/\.[^.]+$/, '').slice(0, 120), source: input, json: jsonInput } })
      if (result.conflicts?.length && !result.added) { setConflicts(result.conflicts); return }
      await onImported(result, restore ? 'all' : destination)
    } catch (err) { setError(err.message) }
    finally { setSaving(false) }
  }
  return <Dialog className="dual-import" title="导入旧对话" close={() => { if (!saving) close() }}>
    <p className="muted">支持官方历史 ZIP、TXT、Markdown、JSON，也可以直接粘贴。导入会新增独立会话。</p>
    <div className={'import-file-area' + (dragging ? ' dragging' : '')}
      onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(true) } }}
      onDragLeave={() => setDragging(false)} onDrop={event => {
        if (!event.dataTransfer.files.length) return
        event.preventDefault(); setDragging(false); choose(event.dataTransfer.files[0])
      }}>
      <input ref={files} type="file" accept=".zip,.txt,.md,.markdown,.json" hidden onChange={event => { choose(event.target.files[0]); event.target.value = '' }} />
      <button type="button" className="button" disabled={saving} onClick={() => files.current.click()}><FileUp size={16} />选择本地文件</button>
      <span>{reading ? '正在读取文件…' : file?.name || '也可拖拽文件到这里'}</span>
      {file && <button type="button" className="text-button" disabled={saving} onClick={() => { setFile(null); setRows(null); resetSelection() }}>移除文件</button>}
    </div>
    {zip ? <div className="import-zip-preview">
      <label><input type="checkbox" checked={selection.size > 0 && selection.size === rows.length} disabled={saving} onChange={event => {
        setSelection(new Set(event.target.checked ? rows.map(row => row.id) : [])); resetSelection()
      }} />选择会话 · {selection.size}/{rows.length}</label>
      {rows.map(row => <label key={row.id}>
        <input type="checkbox" checked={selection.has(row.id)} disabled={saving} onChange={event => {
          const next = new Set(selection)
          if (event.target.checked) next.add(row.id)
          else next.delete(row.id)
          setSelection(next); resetSelection()
        }} />
        <span><strong>{row.title}</strong><small>{row.count} 条消息 · {row.branches} 个分支{row.missing ? ' · 缺失附件 ' + row.missing + ' 个' : ''}</small></span>
      </label>)}
    </div> : <label className="stack import-field">或粘贴聊天内容
      <textarea rows={4} value={paste} disabled={saving || reading} onChange={event => { setPaste(event.target.value); resetSelection() }}
        placeholder="例如：我：还记得那家书店吗？" />
    </label>}
    {restore ? <p className="import-preview"><FileArchive size={16} />本站备份将按原有分类和角色恢复。</p>
      : <div className="import-destination">
        <label className="stack import-field">导入到<select value={destination} disabled={busy} onChange={event => { setDestination(event.target.value); resetSelection() }}>
          <option value="general">AI 对话</option><option value="role">角色故事</option>
        </select></label>
        {destination === 'role' && <label className="stack import-field">关联角色<select value={card} disabled={busy} onChange={event => { setCard(event.target.value); resetSelection() }}>
          <option value="">请选择角色</option>{cards.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}
        </select></label>}
      </div>}
    {preview?.entries && <p className="muted small-text">识别到 {preview.entries.length} 段对话，共 {preview.entries.reduce((sum, entry) => sum + entry.messages.length, 0)} 条消息。未识别发言人的内容会按原文保留。</p>}
    <p className="muted small-text">导入的原文保存在历史记录中。续聊时可参考识别出的问答。</p>
    {(error || parseError) && <p role="alert" className="inline-error">{error || parseError}</p>}
    {conflicts.length > 0 ? <div className="stack">
      <p>有 {conflicts.length} 段与已导入版本不同。请选择处理方式。</p>
      <div className="actions"><button className="button" disabled={busy} onClick={() => submit('skip')}>跳过冲突</button>
        <button className="button primary" disabled={busy} onClick={() => submit('copy')}>导入为独立副本</button></div>
    </div> : <div className="actions">
      <button className="button" type="button" disabled={saving} onClick={close}>取消</button>
      <button className="button primary" type="button" disabled={busy || !(zip ? selection.size : preview) ||
        !restore && destination === 'role' && !selectedCard} onClick={() => submit()}>
        {saving && <LoaderCircle size={16} className="spin" />}{saving ? '正在导入…' : '确认导入到历史中心'}
      </button>
    </div>}
    <a className="text-button import-sample" href="/example-deepseek-v3.zip" download>下载示例 ZIP</a>
  </Dialog>
}
