// session 資料夾的 TMP_DIR 裡的暫存檔：已經沒有程式寫它，這裡只清掉使用者機器上留下來的。

import { TMP_DIR } from './config'
import type { Io } from './io'
import { removePath } from './shell'

/** Deletes TMP_DIR with what is left in it (session start); nothing to do once it is gone. */
export async function cleanTemp(io: Io) {
  const dir = `${await io.root()}/${TMP_DIR}`
  if (await io.exists(dir)) await removePath(io, dir)
}
