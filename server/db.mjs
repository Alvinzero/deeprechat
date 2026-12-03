import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHmac, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import { resolve } from 'node:path'

export const directory = resolve(process.env.DATA_DIR || '.data')
mkdirSync(directory, { mode: 0o700, recursive: true })

const schema = `
CREATE TABLE IF NOT EXISTS accounts (
  id uuid PRIMARY KEY, email text UNIQUE, password text, created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS username text;
CREATE UNIQUE INDEX IF NOT EXISTS accounts_username ON accounts(lower(username)) WHERE username IS NOT NULL;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS adult_verified_at timestamptz;
CREATE TABLE IF NOT EXISTS sessions (
  hash text PRIMARY KEY, owner uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires timestamptz NOT NULL
);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS operator_login boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS model_connections (
  owner uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  credential text NOT NULL, payload text NOT NULL
);
CREATE TABLE IF NOT EXISTS chats (
  owner uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id uuid NOT NULL,
  payload text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
  source_id text, fingerprint text, PRIMARY KEY(owner, id), UNIQUE(owner, source_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS chats_owner_time ON chats(owner, updated_at DESC);
CREATE TABLE IF NOT EXISTS characters (
  owner uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id uuid NOT NULL,
  payload text NOT NULL, PRIMARY KEY(owner, id)
);
CREATE TABLE IF NOT EXISTS character_covers (
  owner uuid NOT NULL, id uuid NOT NULL, version uuid NOT NULL, bytes text NOT NULL,
  PRIMARY KEY(owner,id), FOREIGN KEY(owner,id) REFERENCES characters(owner,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS story_covers (
  owner uuid NOT NULL, id uuid NOT NULL, version uuid NOT NULL, bytes text NOT NULL,
  PRIMARY KEY(owner,id), FOREIGN KEY(owner,id) REFERENCES chats(owner,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS role_favorites (
  owner uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, card uuid NOT NULL,
  PRIMARY KEY(owner, card)
);
CREATE TABLE IF NOT EXISTS files (
  owner uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id uuid NOT NULL,
  chat uuid NOT NULL, payload text NOT NULL, bytes text NOT NULL, upstream text,
  PRIMARY KEY(owner, id), FOREIGN KEY(owner, chat) REFERENCES chats(owner, id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS pending_file_deletes (id text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE pending_file_deletes ADD COLUMN IF NOT EXISTS owner uuid;
ALTER TABLE pending_file_deletes ADD COLUMN IF NOT EXISTS credential text;
CREATE TABLE IF NOT EXISTS file_upstreams (
  owner uuid NOT NULL, file uuid NOT NULL, credential text NOT NULL, upstream text NOT NULL,
  PRIMARY KEY(owner, file, credential), FOREIGN KEY(owner, file) REFERENCES files(owner, id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS imports (
  owner uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id uuid NOT NULL,
  payload text NOT NULL, PRIMARY KEY(owner, id)
);
CREATE TABLE IF NOT EXISTS generation (
  owner uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, id uuid NOT NULL, chat uuid NOT NULL,
  reply uuid, kind text NOT NULL DEFAULT 'chat', status text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(), reserved integer NOT NULL DEFAULT 0,
  cost integer NOT NULL DEFAULT 0, input integer NOT NULL DEFAULT 0,
  cached integer NOT NULL DEFAULT 0, output integer NOT NULL DEFAULT 0,
  PRIMARY KEY(owner, id)
);
CREATE INDEX IF NOT EXISTS generation_time ON generation(started_at);
ALTER TABLE generation ADD COLUMN IF NOT EXISTS billing_source text NOT NULL DEFAULT 'site';
ALTER TABLE generation ADD COLUMN IF NOT EXISTS token_hold bigint NOT NULL DEFAULT 0;
ALTER TABLE generation ADD COLUMN IF NOT EXISTS token_debit bigint NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS wallet_credits (
  id uuid PRIMARY KEY, owner uuid NOT NULL REFERENCES accounts(id), kind text NOT NULL,
  tokens bigint NOT NULL CHECK(tokens > 0), amount_fen integer NOT NULL DEFAULT 0,
  reference text NOT NULL, actor uuid REFERENCES accounts(id), created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(kind,reference), CHECK ((kind='device' AND amount_fen=0 AND actor IS NULL)
    OR (kind='recharge' AND amount_fen>0 AND actor IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS wallet_one_gift_per_account ON wallet_credits(owner) WHERE kind='device';
CREATE INDEX IF NOT EXISTS wallet_owner_time ON wallet_credits(owner,created_at);
CREATE INDEX IF NOT EXISTS wallet_credit_time ON wallet_credits(created_at);
CREATE TABLE IF NOT EXISTS budget_guard (id integer PRIMARY KEY);
INSERT INTO budget_guard VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS feedback (
  id uuid PRIMARY KEY, owner uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  category text NOT NULL, payload text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
`

const pool = process.env.DATABASE_URL ? new pg.Pool({ connectionString: process.env.DATABASE_URL }) : null
const embedded = pool ? null : new PGlite(resolve(directory, 'pg'))
if (pool) await pool.query(schema)
else await embedded.exec(schema)

export const db = pool || embedded
export async function transaction(work) {
  if (!pool) return embedded.transaction(work)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
export const one = async (conn, sql, params = []) => (await conn.query(sql, params)).rows[0]

function getKey() {
  if (process.env.DATA_KEY) {
    if (!/^[0-9a-f]{64}$/i.test(process.env.DATA_KEY)) throw new Error('DATA_KEY 需要 64 位十六进制字符')
    return Buffer.from(process.env.DATA_KEY, 'hex')
  }
  const path = resolve(directory, 'storage.key')
  if (pool) throw new Error('外部 PostgreSQL 必须配置持久的 DATA_KEY')
  try {
    writeFileSync(path, randomBytes(32), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  const key = readFileSync(path)
  if (key.length !== 32) throw new Error('本地数据密钥已损坏')
  return key
}
const key = getKey()
export const signDevice = id => createHmac('sha256',key).update('device:' + id).digest('hex')

export function lockBytes(bytes) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([cipher.update(bytes), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')
}

export function unlockBytes(value) {
  const bytes = Buffer.from(value, 'base64')
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  cipher.setAuthTag(bytes.subarray(12, 28))
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()])
}

export const seal = value => lockBytes(Buffer.from(JSON.stringify(value)))
export const unseal = value => JSON.parse(unlockBytes(value).toString('utf8'))
