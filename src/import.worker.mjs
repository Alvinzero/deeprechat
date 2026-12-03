import { parseArchive } from '../shared/archive.mjs'

self.onmessage = async ({ data }) => {
  try {
    const rows = await parseArchive(data, progress => self.postMessage({ progress }))
    self.postMessage({ rows })
  } catch (error) {
    self.postMessage({ error: error.name === 'ArchiveError' ? 'ZIP 结构损坏或格式不受支持，请重新导出。' : error.message })
  }
}
