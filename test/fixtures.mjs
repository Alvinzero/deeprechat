import { strToU8, zipSync } from 'fflate'

export const stamp = '2026-11-18T12:00:00.000Z'
export const question = (id, parent, content, extras = []) => ({
  id, parent_id: parent, role: 'USER', status: 'FINISHED', thinking_enabled: false,
  search_enabled: false, accumulated_token_usage: 0, inserted_at: stamp,
  fragments: [{ type: 'REQUEST', content }, ...extras],
})
export const answer = (id, parent, content) => ({
  ...question(id, parent, content), role: 'ASSISTANT', fragments: [{ type: 'RESPONSE', content }],
})
export const session = (id, title, messages, current = messages.at(-1).id) => ({
  id, title, pinned: false, current_message_id: current, inserted_at: stamp, updated_at: stamp, messages,
})
const picturePath = 'chat_sessions/artifact_files/image_古籍.png'
const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=', 'base64')
const attachment = (id, name, image, path) => ({
  id, file_name: name, file_size: 68, token_usage: null, inserted_at: stamp, export_path: path, is_image: image,
  width: image ? 1 : null, height: image ? 1 : null,
})
export const records = [
  session('story', '阿岚 · 古籍修复室', [
    question(1, null, '阿岚，你还记得我吗？'),
    answer(2, 1, '当然记得，小满。我们约好周六归还《山海经》。'),
    question(3, 2, '好，那我周六来。'),
    answer(4, 3, '周六下午我会在修复室等你。'),
    question(5, 2, '如果周六下雨呢？'),
    answer(6, 5, '下雨就改约周日下午，记得先告诉我。'),
  ], 4),
  session('ordinary', '一次普通问答', [question(1, null, '如何记录我读过的书？'), answer(2, 1, '记下书名、完成日期和一个印象最深的段落。')]),
  session('artifact', '带附件的对话', [
    question(1, null, '这些是我的参考资料。', [{ type: 'FILE', files: [
      attachment('image', '古籍.png', true, picturePath),
      attachment('paper', '修复计划.pdf', false, null),
    ] }]),
    answer(2, 1, '我收到了你的参考资料。'),
  ]),
]

export function archive(sessions = records, version = 3) {
  const encode = value => strToU8(JSON.stringify(value))
  return zipSync({
    'manifest.json': encode({ export_format_version: version }),
    'user.json': encode({ unused: '合成样本，模拟账号字段' }),
    ...Object.fromEntries(sessions.map(row => ['chat_sessions/' + row.id + '.json', encode(row)])),
    'chat_session_index.json': encode(sessions.map(row => ({ ...row, messages: undefined, message_count: row.messages.length }))),
    ...(sessions.some(row => row.id === 'artifact') ? { [picturePath]: picture } : {}),
  })
}
