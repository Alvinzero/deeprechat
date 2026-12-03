export const transcriptLimit = 2 * 1024 * 1024
const roleOf = value => /^(我|用户|user|human|me)$/iu.test(value) ? 'user'
  : /^(助手|助理|assistant|ai|bot|deepseek|character|角色)$/iu.test(value) ? 'assistant' : null
const segment = /^(?:#{1,6}\s+|\*\*)?(我|用户|user|human|me|助手|助理|assistant|ai|bot|deepseek|character|角色)\s*(?:\*\*)?[:：]\s*(?:\*\*)?(.*)$/iu

export function readTranscript(source, json = false) {
  const input = source.replace(/^\uFEFF/, '').trim()
  if (!input) throw new Error('请选择文件或粘贴对话内容。')
  if (json || /^\s*[\[{]/u.test(input)) {
    let object
    try { object = JSON.parse(input) }
    catch { if (json) throw new Error('JSON 无法读取，请检查文件格式。') }
    if (object?.format === 'deeprechat-backup' || object?.format === 'xuyu-backup') return { backup: true }
    if (object !== undefined) {
      const sessions = Array.isArray(object?.sessions) ? object.sessions
        : Array.isArray(object?.conversations) ? object.conversations
          : Array.isArray(object) && object[0]?.messages ? object
            : [{ title: object?.title, messages: object?.messages ?? object }]
      if (!sessions.length || sessions.length > 100) throw new Error('每次可导入 1 至 100 段对话。')
      return { entries: sessions.map(session => {
        if (!Array.isArray(session?.messages) || !session.messages.length) throw new Error('JSON 缺少有效的 messages 对话数组。')
        const messages = session.messages.map(item => {
          const body = item?.text ?? item?.content
          if (typeof body !== 'string' || !body.trim()) throw new Error('JSON 中有无法识别的消息正文。')
          return { role: roleOf(item.role ?? item.who ?? ''), text: body }
        })
        return { title: typeof session.title === 'string' ? session.title.trim().slice(0, 120) : '', messages }
      }) }
    }
  }
  const messages = []
  for (const line of input.split(/\r?\n/u)) {
    const heading = segment.exec(line.trimStart())
    if (heading) messages.push({ role: roleOf(heading[1]), text: heading[2] })
    else if (messages.length) messages.at(-1).text += '\n' + line
    else messages.push({ role: null, text: line })
  }
  const readable = messages.filter(item => item.text.trim())
  if (!readable.length) throw new Error('没有识别到消息正文。')
  return { entries: [{ title: '', messages: readable }] }
}
