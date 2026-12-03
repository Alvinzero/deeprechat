export async function api(path, options = {}) {
  const { body, ...rest } = options
  const response = await fetch('/api' + path, {
    ...rest, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...rest.headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw Object.assign(new Error(error.error ?? '服务暂时无法连接。'), { status: response.status })
  }
  if (response.headers.get('Content-Type')?.includes('text/event-stream')) return response
  return response.json()
}

export function asBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取文件失败，请重新选择。'))
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.readAsDataURL(blob)
  })
}
