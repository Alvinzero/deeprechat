import { unzipSync } from 'fflate'
import { imageMime } from '../shared/archive.mjs'
import { attachmentSpec } from '../shared/attachment-formats.mjs'

const headers = {
  bmp: Buffer.from('BM'),
  pdf: Buffer.from('%PDF-'),
  ole: Buffer.from('d0cf11e0a1b11ae1', 'hex'),
}
const zipEntries = { docx: 'word/document.xml', pptx: 'ppt/presentation.xml', xlsx: 'xl/workbook.xml', epub: 'META-INF/container.xml' }

export function decodeAttachmentText(bytes) {
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
    : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8'
  return new TextDecoder(encoding, { fatal: true }).decode(bytes)
}

export function verifyAttachment(name, bytes) {
  const spec = attachmentSpec(name)
  if (!spec || !bytes.length) return
  const header = headers[spec.kind]
  if (header) return bytes.subarray(0, header.length).equals(header) ? spec : undefined
  switch (spec.kind) {
    case 'image': return imageMime(bytes) === spec.type ? spec : undefined
    case 'tiff': return ['49492a00', '4d4d002a'].includes(bytes.subarray(0, 4).toString('hex')) ? spec : undefined
    case 'mobi': return bytes.subarray(60, 68).toString('ascii') === 'BOOKMOBI' ? spec : undefined
    case 'zip': {
      let found = false
      try {
        unzipSync(bytes, { filter: ({ name: entry }) => {
          if (entry === zipEntries[spec.ext]) found = true
          return false
        } })
      } catch { return }
      return found ? spec : undefined
    }
    case 'text': {
      try {
        const value = decodeAttachmentText(bytes)
        if (!/[\u0000-\u0008\u000b\u000e-\u001f]/u.test(value)) return spec
      } catch {}
    }
  }
}
