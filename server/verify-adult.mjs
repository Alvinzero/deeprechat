import { db, one } from './db.mjs'
import { uuid } from './util.mjs'

const id = uuid.parse(process.argv[2])
const action = process.argv[3]
if (!['approve', 'revoke'].includes(action)) {
  throw new Error('用法：node --env-file-if-exists=.env server/verify-adult.mjs <账号 UUID> approve|revoke')
}
const row = await one(db, `UPDATE accounts SET adult_verified_at=${action === 'approve' ? 'now()' : 'NULL'}
  WHERE id=$1 AND (email IS NOT NULL OR username IS NOT NULL) RETURNING id`, [id])
if (!row) throw new Error('未找到对应注册账号。')
console.log(action === 'approve' ? '已记录已核验状态。' : '已撤销已核验状态。')
await db.end?.()
await db.close?.()
