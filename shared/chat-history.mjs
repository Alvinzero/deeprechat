const dayFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
})
const day = 86_400_000

export function groupChatHistory(chats, now = new Date()) {
  const today = Date.parse(dayFormat.format(now))
  const groups = new Map()
  const pinned = chats.filter(chat => chat.pinnedAt).toSorted((a, b) => b.pinnedAt.localeCompare(a.pinnedAt))
  if (pinned.length) groups.set('置顶', pinned)

  for (const chat of chats) {
    if (chat.pinnedAt) continue
    const date = new Date(chat.updated)
    const key = Number.isFinite(+date) ? dayFormat.format(date) : null
    const age = (today - Date.parse(key)) / day
    const label = !key ? '更早' : age <= 0 ? '今天' : age === 1 ? '昨天'
      : age < 7 ? '7 天内' : age < 30 ? '30 天内' : key.slice(0, 7)
    if (!groups.has(label)) groups.set(label, [])
    groups.get(label).push(chat)
  }
  return [...groups]
}
