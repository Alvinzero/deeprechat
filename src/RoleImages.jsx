import React, { useRef, useState } from 'react'
import { ImagePlus } from 'lucide-react'
import { coverLimit, coverMaxEdge } from '../shared/cover-image.mjs'
import { imageMime } from '../shared/archive.mjs'
import { asBase64 } from './api.mjs'
import wenYu from './assets/roles/wen-yu.webp'
import ruanQing from './assets/roles/ruan-qing.webp'
import songZhao from './assets/roles/song-zhao.webp'
import chengQi from './assets/roles/cheng-qi.webp'

const portraits = {
  '8d4d9ef2-ced7-49d5-8caf-96bbcf3539c5': wenYu,
  '8d4d9ef2-ced7-49d5-8caf-96bbcf3539c6': ruanQing,
  '8d4d9ef2-ced7-49d5-8caf-96bbcf3539c7': songZhao,
  '8d4d9ef2-ced7-49d5-8caf-96bbcf3539c8': chengQi,
}

export const coverURL = (kind, record) => record?.coverVersion
  ? `/api/${kind === 'story' ? 'chats' : 'characters'}/${record.id}/cover?v=${record.coverVersion}` : ''

export const roleImage = role => role ? coverURL('role', role) || portraits[role.id] : undefined
export const coverPreview = (change, existing) => change === undefined ? existing : change ? 'data:image/jpeg;base64,' + change : ''

export function RolePicture({ role, src = roleImage(role), className = 'avatar', loading = 'lazy' }) {
  const [failed, setFailed] = useState('')
  return <span aria-hidden="true" className={`${className} ${role?.color || 'indigo'}`}>
    {src && failed !== src ? <img src={src} alt="" loading={loading} onError={() => setFailed(src)} /> : [ ...(role?.name?.trim() || '角') ][0]}
  </span>
}

export async function readCover(file) {
  if (file.size > 12 * 1024 * 1024) throw new Error('请选择 12 MB 以内的图片。')
  const mime = imageMime(new Uint8Array(await file.slice(0, 12).arrayBuffer()))
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) throw new Error('请选择 JPG、PNG 或 WebP 图片。')
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('图片无法读取，请选择 JPG、PNG 或 WebP。') })
  try {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d', { alpha: false })
    for (let edge = coverMaxEdge; edge >= 512; edge -= 256) {
      const scale = Math.min(edge / Math.max(bitmap.width, bitmap.height), 1)
      canvas.width = Math.max(1, Math.round(scale * bitmap.width))
      canvas.height = Math.max(1, Math.round(scale * bitmap.height))
      context.fillStyle = '#f7f7ff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const image = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.87))
      if (image && image.size <= coverLimit) return asBase64(image)
    }
    throw new Error('图片处理失败，请换一张再试。')
  } finally { bitmap.close() }
}

export function CoverPicker({ current, value, onChange, reading, onReading, disabled, label, wide = false }) {
  const input = useRef()
  const [error, setError] = useState('')
  const preview = coverPreview(value, current)
  async function select(file) {
    if (!file) return
    setError('')
    onReading(true)
    try { onChange(await readCover(file)) }
    catch (problem) { setError(problem.message) }
    finally { onReading(false) }
  }
  return <fieldset className={'cover-picker' + (wide ? ' wide-cover-picker' : '')}>
    <legend>{label}</legend>
    <div className={'cover-picker-preview' + (preview ? ' has-image' : '')}>
      {preview ? <img src={preview} alt="封面预览" /> : <ImagePlus size={23} aria-hidden="true" />}
    </div>
    <div className="cover-picker-controls">
      <input ref={input} type="file" hidden accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" onChange={event => {
        select(event.target.files[0]); event.target.value = ''
      }} />
      <button type="button" className="button small" disabled={reading || disabled} onClick={() => input.current.click()}>
        {reading ? '正在读取…' : preview ? '更换图片' : '上传图片'}
      </button>
      {preview && <button type="button" className="text-button" disabled={reading || disabled} onClick={() => { onChange(null); setError('') }}>移除图片</button>}
      <small>{wide && '建议使用横图。'}JPG、PNG、WebP，最大 12 MB</small>
      {error && <p role="alert" className="inline-error">{error}</p>}
    </div>
  </fieldset>
}
