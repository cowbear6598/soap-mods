// 各分頁共用的動作：跑指令、刪檔案、打開網址／資料夾／檔案。

import type { ProcessRunInit } from 'claude-code'

import { errorText, failure } from './errors'
import type { Io } from './io'
import { powershellArgv } from './powershell'

// 跑指令，結束碼不是 0 就丟出錯誤；what 是錯誤訊息裡的名稱。
export async function runOk(io: Io, argv: string[], what: string, init?: ProcessRunInit) {
  const r = await io.run(argv, init)
  if (r.exitCode !== 0) throw failure(r, what)

  return r
}

// Windows 用 PowerShell，其他（macOS）用 ps、lsof、kill。平台不會變，問一次就記著。
let windows: boolean | undefined

export async function isWindows(io: Io) {
  windows ??= (await io.osEnv()) === 'Windows_NT'

  return windows
}

// 刪檔案或整個資料夾（diff、Files、Spec、Wiki 都走這裡）：macOS 用 rm -rf，Windows 用 PowerShell 的 Remove-Item；
// 路徑從環境變數給，不拼進指令。連結（junction、symlink）只刪連結本身：Windows PowerShell 的 Remove-Item -Recurse 會進到目標裡刪。
const REMOVE_ARGV = powershellArgv(
  "$ErrorActionPreference = 'Stop'; $i = Get-Item -LiteralPath $env:SOAP_PATH -Force; if ($i.Attributes -band [IO.FileAttributes]::ReparsePoint) { $i.Delete() } else { Remove-Item -LiteralPath $env:SOAP_PATH -Recurse -Force }",
)

// 只刪 within 底下的東西（預設 session 資料夾）：不在它底下、或路徑裡有 . 和 .. 的不刪。
// 比的時候不分大小寫、斜線方向：repo 的根目錄是 git 給的（C:/…），session 資料夾是引擎給的。
export async function removePath(io: Io, abs: string, within?: string) {
  const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase()
  const root = `${norm(within ?? (await io.root())).replace(/\/$/, '')}/`
  const rel = norm(abs)
  if (!rel.startsWith(root) || rel.slice(root.length).split('/').some(p => p === '' || p === '.' || p === '..')) {
    throw new Error(within === undefined ? 'outside the session folder' : 'outside the repo')
  }
  if (await isWindows(io)) await runOk(io, REMOVE_ARGV, 'Remove-Item', { env: { SOAP_PATH: abs } })
  else await runOk(io, ['rm', '-rf', '--', abs], 'rm')
}

// 在瀏覽器打開網址：網址從環境變數給 PowerShell，不拼進指令。
const OPEN_URL_ARGV = powershellArgv("$ErrorActionPreference = 'Stop'; Start-Process $env:SOAP_URL")

export async function openUrl(io: Io, url: string) {
  if (await isWindows(io)) await runOk(io, OPEN_URL_ARGV, 'Start-Process', { env: { SOAP_URL: url } })
  else await runOk(io, ['open', url], 'open')
}

// 在 Finder／檔案總管打開資料夾，沒有就先建立。Windows 由 Start-Process 開（直接跑 explorer 會照引擎隱藏子程式視窗的設定開成看不見的視窗）；
// 路徑從環境變數給，不拼進指令。
const OPEN_DIR_ARGV = powershellArgv(
  "$ErrorActionPreference = 'Stop'; New-Item -ItemType Directory -Force -Path $env:SOAP_PATH | Out-Null; Start-Process $env:SOAP_PATH",
)

export async function openDir(io: Io, abs: string) {
  if (await isWindows(io)) await runOk(io, OPEN_DIR_ARGV, 'Explorer', { env: { SOAP_PATH: abs.replace(/\//g, '\\') } })
  else {
    await runOk(io, ['mkdir', '-p', '--', abs], 'mkdir')
    await runOk(io, ['open', abs], 'open')
  }
}

// 用系統預設的 app 開檔案：同 openUrl，Windows 的路徑換成反斜線。
export async function openFile(io: Io, abs: string) {
  await openUrl(io, (await isWindows(io)) ? abs.replace(/\//g, '\\') : abs)
}

// 各處的 Open：開了跳 toast，回 ''；開不成回原因，由呼叫的地方寫在原地。label 是 toast 和原因裡的名稱。
export async function openReason(io: Io, label: string, open: () => Promise<unknown>) {
  try {
    await open()
  } catch (err) {
    return `Couldn't open ${label}: ${errorText(err)}`
  }
  io.toast(`Opened ${label}`)

  return ''
}
