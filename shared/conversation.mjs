export function ancestors(conversation, leaf = conversation.current) {
  const nodes = new Map(conversation.messages.map(message => [message.id, message]))
  const path = []
  while (leaf && nodes.has(leaf)) {
    const node = nodes.get(leaf)
    path.push(node)
    leaf = node.parent
  }
  return path.reverse()
}

export function roleAt(conversation, leaf = conversation.current) {
  if (Object.hasOwn(conversation.bindings, leaf ?? 'root')) return conversation.bindings[leaf ?? 'root']
  const bound = ancestors(conversation, leaf).findLast(message => Object.hasOwn(message, 'persona'))
  return bound ? bound.persona : conversation.bindings.root ?? null
}

export const readable = message => ['done', 'stopped', 'length'].includes(message.status)
  && !message.template && (message.text.trim() || message.files?.some(file => file.id))

export function storyPath(conversation, leaf, persona) {
  const path = ancestors(conversation, leaf)
  const roleId = persona?.id ?? null
  const previous = path.findLastIndex(node => {
    if (node.role !== 'user' || conversation.imported && node.sourceId !== undefined) return false
    const bound = Object.hasOwn(node, 'persona') ? node.persona : roleAt(conversation, node.parent)
    return (bound?.id ?? null) !== roleId
  })
  if (previous < 0) return path
  const after = previous + 1
  return path.slice(path[after]?.role === 'assistant' ? after + 1 : after)
}
