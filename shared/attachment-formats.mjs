const MB = 1024 * 1024
export const attachmentLimits = { count: 3, file: 8 * MB, total: 20 * MB }

const formats = {}
function register(extensions, type, kind, purpose) {
  for (const ext of extensions.split(' ')) formats[ext] = { ext, type, kind, purpose, image: kind === 'image' }
}

register('png', 'image/png', 'image')
register('jpg jpeg', 'image/jpeg', 'image')
register('gif', 'image/gif', 'image')
register('webp', 'image/webp', 'image')
register('bmp', 'image/bmp', 'bmp', 'text_recognition')
register('tif tiff', 'image/tiff', 'tiff', 'text_recognition')
register('pdf', 'application/pdf', 'pdf', 'text_recognition')
register('doc', 'application/msword', 'ole', 'text_recognition')
register('ppt', 'application/vnd.ms-powerpoint', 'ole', 'text_recognition')
register('xls', 'application/vnd.ms-excel', 'ole', 'user_data')
register('docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'zip', 'text_recognition')
register('pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'zip', 'text_recognition')
register('xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'zip', 'user_data')
register('epub', 'application/epub+zip', 'zip', 'user_data')
register('mobi', 'application/x-mobipocket-ebook', 'mobi', 'user_data')
register('csv', 'text/csv', 'text', 'user_data')
register('json', 'application/json', 'text', 'user_data')
register('md markdown', 'text/markdown', 'text', 'user_data')
register('txt tsv log xml yaml yml html htm css js jsx ts tsx py java c cpp h hpp go rs rb php sh sql toml ini r swift kt', 'text/plain', 'text', 'user_data')

export function attachmentSpec(name) {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase()
  return Object.hasOwn(formats, ext) ? formats[ext] : undefined
}

export function acceptsAttachment(mode, name) {
  const spec = attachmentSpec(name)
  if (!spec) return false
  if (mode === 'official') return true
  if (mode === 'image-text') return spec.image || spec.kind === 'text'
  return mode === 'text' && spec.kind === 'text'
}

export function attachmentAccept(mode) {
  return Object.keys(formats).map(ext => '.' + ext).filter(name => acceptsAttachment(mode, name)).join(',')
}

export const attachmentModeHelp = {
  'none': '当前试聊仅支持文字消息。',
  'text': '当前线路支持纯文本附件。图片和文档可切换到官方 DeepSeek。',
  'image-text': '当前线路支持图片和纯文本附件。PDF、Word 等文档请使用官方 DeepSeek。',
}

export function attachmentSelectionError(files) {
  if (files.length > attachmentLimits.count) return '每条消息最多添加 3 个附件。'
  if (files.some(file => file.size > attachmentLimits.file)) return '单个附件不得超过 8 MB。'
  if (files.reduce((sum, file) => sum + file.size, 0) > attachmentLimits.total) return '本条消息的附件总计不得超过 20 MB。'
}

export function selectAttachments(items, current, mode = 'official') {
  const files = [...current]
  const rejected = []
  for (const file of items) {
    const spec = attachmentSpec(file.name)
    const error = !spec ? '格式暂不支持' : !acceptsAttachment(mode, file.name) ? attachmentModeHelp[mode] : !file.size ? '文件为空'
      : file.name.length > 200 ? '文件名过长' : attachmentSelectionError([...files, file])
    if (error) rejected.push(file.name + ' · ' + error)
    else files.push({ id: crypto.randomUUID(), file, name: file.name, size: file.size,
      image: spec.image, type: spec.type, layout: false })
  }
  return { files, rejected }
}
