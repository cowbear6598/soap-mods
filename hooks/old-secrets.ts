// 拿掉的 DB、HTTP 子分頁留在使用者機器上的機密：session 開始時清掉 Keychain 的項目和 $.store 的記錄（DPAPI 密文就在記錄裡）。
// Keychain 的項目刪不掉（沒有 security、被拒絕）就留著，所以名稱照樣給 secret-guard.ts 擋。

import type { Io } from './io'
import { KEYCHAIN, OLD_KEYCHAIN, toHex } from './secret'

const DB = { key: 'db.connections', service: 'soap-mods-db' }
const HTTP = { key: 'http.secrets', service: 'soap-mods-http' }
// HTTP 選的環境、@prompt 填過的值：不在 Keychain，一起清。
const HTTP_PLAIN_KEYS = ['http.env', 'http.prompts']

export const OLD_SECRET_NAMES = [DB.service, DB.key, HTTP.service, HTTP.key]

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isInKeychain = (saved: unknown) => saved === KEYCHAIN || saved === OLD_KEYCHAIN

// DB：連線的陣列，Keychain 的 account 是連線的 id。
const dbAccounts = (raw: unknown) =>
  (Array.isArray(raw) ? raw : []).flatMap(c => (isRecord(c) && typeof c.id === 'string' && isInKeychain(c.secret) ? [c.id] : []))

// HTTP：session 資料夾 → 環境 → 變數名稱 → 記號，Keychain 的 account 是那三個接起來的十六進位。
const httpAccounts = (raw: unknown) =>
  Object.entries(isRecord(raw) ? raw : {}).flatMap(([root, envs]) =>
    Object.entries(isRecord(envs) ? envs : {}).flatMap(([env, names]) =>
      Object.entries(isRecord(names) ? names : {}).flatMap(([name, saved]) => (isInKeychain(saved) ? [toHex(`${root}\n${env}\n${name}`)] : [])),
    ),
  )

async function forget(io: Io, { key, service }: { key: string; service: string }, accountsOf: (raw: unknown) => string[]) {
  const raw = await io.storeGet(key)
  if (raw === undefined || raw === null) return
  for (const account of accountsOf(raw)) await io.run(['security', 'delete-generic-password', '-s', service, '-a', account]).catch(() => undefined)
  await io.storeDelete(key)
}

/** Deletes what the removed DB and HTTP tabs kept: their Keychain items and $.store entries. Nothing to do once they are gone. */
export async function forgetOldSecrets(io: Io) {
  await Promise.all([forget(io, DB, dbAccounts), forget(io, HTTP, httpAccounts), ...HTTP_PLAIN_KEYS.map(key => forget(io, { key, service: '' }, () => []))])
}
