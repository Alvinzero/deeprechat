import React, { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Mic, Square, Volume2 } from 'lucide-react'
import { api, asBase64 } from './api.mjs'

async function toWav(blob) {
  const Context = window.AudioContext ?? window.webkitAudioContext
  if (!Context) throw new Error('当前浏览器无法转换录音，请上传 WAV 文件。')
  const audio = new Context({ sampleRate: 16000 })
  try {
    const decoded = await audio.decodeAudioData(await blob.arrayBuffer())
    const samples = decoded.getChannelData(0)
    const buffer = new ArrayBuffer(44 + samples.length * 2)
    const view = new DataView(buffer)
    function mark(offset, value) {
      for (const [i, char] of [...value].entries()) view.setUint8(offset + i, char.charCodeAt(0))
    }
    mark(0, 'RIFF'); view.setUint32(4, buffer.byteLength - 8, true)
    mark(8, 'WAVE'); mark(12, 'fmt '); view.setUint32(16, 16, true)
    view.setUint16(20, 1, true); view.setUint16(22, 1, true)
    view.setUint32(24, decoded.sampleRate, true); view.setUint32(28, decoded.sampleRate * 2, true)
    view.setUint16(32, 2, true); view.setUint16(34, 16, true)
    mark(36, 'data'); view.setUint32(40, samples.length * 2, true)
    for (let i = 0; i < samples.length; i++) {
      const sample = Math.max(-1, Math.min(1, samples[i]))
      view.setInt16(44 + i * 2, sample * (sample < 0 ? 32768 : 32767), true)
    }
    return new Blob([buffer], { type: 'audio/wav' })
  } finally { await audio.close() }
}

export function VoiceInput({ disabled, onText, notify }) {
  const [state, setState] = useState('idle')
  const active = useRef(null)
  const mounted = useRef(true)
  const updateDraft = useRef(onText)
  updateDraft.current = onText
  const file = useRef(null)
  useEffect(() => () => {
    mounted.current = false
    if (active.current?.recorder?.state === 'recording') active.current.recorder.stop()
    active.current?.controller?.abort()
    active.current?.stream?.getTracks().forEach(track => track.stop())
    clearTimeout(active.current?.timer)
  }, [])
  const recognize = async audio => {
    const controller = new AbortController()
    active.current = { controller }
    setState('working')
    try {
      if (audio.size > 8 * 1024 * 1024) throw new Error('音频文件过大，最大 8 MB。')
      const response = await api('/voice/transcribe', { method: 'POST', signal: controller.signal,
        body: { id: crypto.randomUUID(), data: await asBase64(audio) } })
      if (mounted.current && response.text.trim()) updateDraft.current(response.text)
      else if (mounted.current) notify('未识别到文字，可以重新录音。')
    } catch (error) { if (mounted.current && !controller.signal.aborted) notify(error.message) }
    finally { if (mounted.current) setState('idle'); active.current = null }
  }
  const record = async () => {
    if (state === 'recording') return active.current?.recorder.stop()
    if (state !== 'idle') return
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return file.current.click()
    setState('requesting')
    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!mounted.current) { stream.getTracks().forEach(track => track.stop()); return }
      const recorder = MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')
        ? new MediaRecorder(stream, { mimeType: 'audio/ogg;codecs=opus' }) : new MediaRecorder(stream)
      const chunks = []
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
      recorder.onstop = async () => {
        stream.getTracks().forEach(track => track.stop())
        clearTimeout(active.current?.timer)
        if (!mounted.current) return
        setState('working')
        try {
          const blob = new Blob(chunks, { type: recorder.mimeType })
          if (!blob.size) throw new Error('录音为空。')
          await recognize(blob.type.startsWith('audio/ogg') ? blob : await toWav(blob))
        } catch (error) { notify(error.message); setState('idle') }
      }
      recorder.onerror = () => { stream.getTracks().forEach(track => track.stop()); clearTimeout(active.current?.timer); setState('idle'); notify('录音中断。') }
      recorder.start()
      active.current = { recorder, stream, timer: setTimeout(() => { if (recorder.state === 'recording') recorder.stop() }, 90_000) }
      setState('recording')
    } catch {
      stream?.getTracks().forEach(track => track.stop())
      if (mounted.current) { setState('idle'); notify('无法使用麦克风，也可以选择一段已有音频。') }
    }
  }
  const Icon = state === 'recording' ? Square : state === 'working' ? LoaderCircle : Mic
  return <div className="voice-tools">
    <button type="button" disabled={disabled || !['idle', 'recording'].includes(state)} onClick={record}>
      <Icon size={15} className={state === 'working' ? 'spin' : ''} />
      {{ idle: '录音转文字', recording: '结束录音并识别', working: '语音识别中', requesting: '等待麦克风权限' }[state]}
    </button>
    <input ref={file} type="file" hidden accept=".wav,.ogg,audio/wav,audio/ogg" onChange={event => {
      if (event.target.files[0]) recognize(event.target.files[0])
      event.target.value = ''
    }} />
    <button type="button" disabled={disabled || state !== 'idle'} onClick={() => file.current.click()}>上传 WAV 或 Ogg</button>
  </div>
}

export function Speak({ chat, node, notify, voice }) {
  const state = useRef(null)
  const [status, setStatus] = useState('')
  function reset() {
    state.current?.controller.abort()
    state.current?.audio?.pause()
    if (state.current?.url) URL.revokeObjectURL(state.current.url)
    state.current = null
  }
  useEffect(() => reset, [])
  const toggle = async () => {
    if (state.current) { reset(); setStatus(''); return }
    const controller = new AbortController()
    const pending = { controller }
    state.current = pending
    setStatus('loading')
    try {
      const response = await fetch('/api/chats/' + chat + '/speech', { method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: crypto.randomUUID(), node, voice }) })
      if (!response.ok) throw new Error((await response.json()).error ?? '朗读暂时无法使用。')
      const sound = await response.blob()
      if (state.current !== pending) return
      pending.url = URL.createObjectURL(sound)
      pending.audio = new Audio(pending.url)
      pending.audio.onended = () => { reset(); setStatus('') }
      pending.audio.onerror = () => { reset(); setStatus(''); notify('当前设备无法播放这段语音。') }
      await pending.audio.play()
      if (state.current === pending) setStatus('playing')
    } catch (error) {
      if (state.current === pending) { reset(); setStatus(''); notify(error.message) }
    }
  }
  const Icon = status === 'loading' ? LoaderCircle : status === 'playing' ? Square : Volume2
  const label = status ? '停止朗读' : '朗读回复'
  return <button type="button" className="icon-button" aria-label={label} title={label} onClick={toggle}>
    <Icon size={16} className={status === 'loading' ? 'spin' : ''} />
  </button>
}
