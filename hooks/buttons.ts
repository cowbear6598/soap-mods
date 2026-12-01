// 按鈕的暫時狀態：做事中（busyFlag）、做好亮一下（flash）、要按兩次才做（arm、isConfirmed）。

import type { Timer } from 'claude-code'

import { COPIED_MS, DELETE_ARM_MS } from './config'
import type { Io } from './io'

/**
 * A flag for work in flight (a sync, a query) that the panel draws: a module
 * variable, not an atom, so a hot reload in the middle resets it instead of
 * leaving a "Running…" for good. `set` redraws when it changes.
 */
export function busyFlag<T>(init: T) {
  let value = init

  return {
    get: () => value,
    set: (io: Io, next: T) => {
      if (Object.is(value, next)) return
      value = next
      io.invalidate()
    },
  }
}

// 做好了綠底打勾亮一下的按鈕（branch 的 Copy、Wiki 的 @、CI 和 MR 的 Refresh）：整個面板一次只亮一顆，記著它的 key（'' 是沒有），
// COPIED_MS 後收回。放模組變數不放 atom：熱重載後計時器沒了，atom 會一直亮著。
const flashed = busyFlag('')
let flashTimer: Timer | undefined

export const flashedNow = flashed.get

export function flash(io: Io, key: string) {
  flashTimer?.cancel()
  flashed.set(io, key)
  flashTimer = io.after(COPIED_MS, () => flashed.set(io, ''))
}

// 按了要等的按鈕（CI、MR 的 Refresh）：做的時候 get() 是 true（再按不理）；work 回 true（沒失敗，錯誤另外畫）就讓 key 亮一下。
export function pressFlag() {
  const busy = busyFlag(false)

  return {
    get: busy.get,
    run: async (io: Io, key: string, work: () => Promise<boolean>) => {
      if (busy.get()) return
      busy.set(io, true)
      try {
        if (await work()) flash(io, key)
      } finally {
        busy.set(io, false)
      }
    },
  }
}

// 要按兩次的按鈕（打勾、Confirm）：整個面板一次只有一個待確認的 key（'' 是沒有），key 要指到那一個東西
// （svc:stop:<pid>），換了東西才不會一按就做。DELETE_ARM_MS 後收回；按了別的要按兩次的按鈕就換過去。
// 放模組變數不放 atom：atom 熱重載後還在、收回的計時器卻沒了，會一直停在 Confirm；模組變數跟著重載歸零。
const armed = busyFlag('')
let armTimer: Timer | undefined

export const armedNow = armed.get

export function arm(io: Io, key: string) {
  armTimer?.cancel()
  armTimer = io.after(DELETE_ARM_MS, () => disarm(io))
  armed.set(io, key)
}

export function disarm(io: Io) {
  armTimer?.cancel()
  armTimer = undefined
  armed.set(io, '')
}

// 已經待確認就收回、回 true（該做了）；還沒就 arm、回 false。
export function isConfirmed(io: Io, key: string) {
  if (armed.get() === key) {
    disarm(io)

    return true
  }
  arm(io, key)

  return false
}
