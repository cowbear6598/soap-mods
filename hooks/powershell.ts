// Windows 上跑 PowerShell 腳本：腳本編碼後用 -EncodedCommand 給，不用處理引號跳脫。

// powershell -EncodedCommand 吃 UTF-16LE 的 base64。
function encodePowerShell(script: string) {
  let bin = ''
  for (let i = 0; i < script.length; i++) {
    const c = script.charCodeAt(i)
    bin += String.fromCharCode(c & 0xff, c >> 8)
  }

  return btoa(bin)
}

export function powershellArgv(script: string) {
  return ['powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePowerShell(script)]
}
