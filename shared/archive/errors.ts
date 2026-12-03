const messages = {
  backupNewerVersion: '这个版本的归档暂不支持，请检查导出文件版本。',
  backupInvalidVersion: '请使用 DeepSeek 导出的 v3 ZIP 文件。',
  backupIncomplete: '会话 JSON 或索引字段不完整。',
}

export class BackupError extends Error {}
export const fail = (key: string): never => {
  throw new BackupError(messages[key as keyof typeof messages] ?? '归档字段无法识别。')
}
