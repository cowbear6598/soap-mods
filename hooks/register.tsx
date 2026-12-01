// 進入點：狀態（atom）、把 $ 和 atom 包成各分頁的 io（baseIo、gitIo…）、按鈕接到哪個動作，和引擎事件的接線。
// 引擎只讓這個檔案碰 $ 和 atom（傳 $ 給 import 進來的函式、用別的檔案的 atom 都會被擋），
// 所以各分頁的動作在自己的檔案裡（git/、files/、spec/、wiki/、services/、merge/ 的 *actions.ts），只拿 io（io.ts）。

import { atom, read, update } from 'claude-code'
import type { EngineInterface, PaneOpenArgs, Register, RenderSurface } from 'claude-code'

import type { CiView, DocsSubTab, FilesView, GitBranch, GitView, LogView, MrView, ServicesView, SubTabs, SpecView, TabId, WikiView } from '../types'
import { CI_REFRESH_MS, DEFAULT_SUB_TABS, FOCUS_WATCH_MS, GIT_REFRESH_MS, PANEL_TITLE, USAGE_TICK_MS, hasSubTabs } from './config'
import {
  type CiIo,
  actOnJob,
  ciActingNow,
  ciRefreshingNow,
  ciSavingNow,
  clearCi,
  closeJob,
  closePipeline,
  closeRef,
  loadBranches,
  openCiLink,
  openJob,
  openPipeline,
  openRef,
  pressRefreshCi,
  refreshCi,
  retryCiPipeline,
  saveCiToken,
  searchCi,
  showCiPage,
  toggleCiToken,
} from './ci/actions'
import { NO_COVER, coverData, showCover } from './cover'
import {
  EMPTY,
  EMPTY_CI,
  EMPTY_FILE_VIEW,
  EMPTY_FILES,
  EMPTY_LOG,
  EMPTY_MR,
  EMPTY_SERVICES,
  EMPTY_SPEC,
  EMPTY_WIKI,
  NO_COMMIT,
  NO_FILE_MENU,
  NO_MESSAGES,
  NO_WIKI_SENT,
} from './defaults'
import {
  type FilesIo,
  clearFilesQuery,
  deleteFile,
  dropFileRead,
  loadFiles,
  openShownFile,
  reloadFiles,
  reloadShownFiles,
  revealFile,
  searchFiles,
  showFile,
  stepFile,
  toggleFileMenu,
} from './files/actions'
import { copyBranchName, deleteBranch, switchBranch, switchingNow, syncBranches, syncingNow } from './git/branch-actions'
import { changeFile, openCommitDiff, openDiff, stepDiffFile } from './git/diff-actions'
import { clearLogQuery, dropLog, loadLog, openCommits, pickRange, searchLog } from './git/log-actions'
import { abortOp, continueOp } from './git/op-actions'
import { branchRef } from './git/parse'
import type { GitIo } from './git/run'
import { readWorktreeMenu, refresh, refreshRepoList, selectRepo, selectWorktree } from './git/status'
import type { Io } from './io'
import { applyMerge, askClaude, editChunks, jumpConflict, mergeBusy, openMerge, openMergeFile, resetMerge, takeSide } from './merge/actions'
import {
  type MrIo,
  applySuggestion,
  approveMr,
  clearMr,
  closeMr,
  loadMrList,
  mergeMr,
  mrActingNow,
  mrRefreshingNow,
  openMr,
  openMrLink,
  pressRefreshMr,
  refreshMr,
  toggleMrResolved,
} from './mr/actions'
import { patch } from './patch'
import { type ServicesIo, pendingServices, refreshServices, runServiceAction } from './services/actions'
import { armedNow, disarm, flashedNow } from './buttons'
import { isWindows } from './shell'
import { type SpecIo, closeSpec, deleteSpec, doSpec, openSpec, reloadSpec } from './spec/actions'
import { forgetOldSecrets } from './old-secrets'
import { normalizeTabs } from './tabs'
import type { Actions } from './ui/types'
import { type FocusIo, act, checkCover, checkPressed, focusInput, focusWhenShown, isPaneShown, leaveRow } from './ui/focus'
import { renderPanel } from './ui/panel'
import {
  type WikiIo,
  closeWiki,
  currentModel,
  deleteWikiFile,
  distilling,
  distillWiki,
  mentionPath,
  openWikiDraft,
  openWikiPage,
  reloadWiki,
  selectWikiModel,
  sendWikiPages,
  settleWikiDraft,
  toggleWikiPage,
  uncheckAllWikiPages,
} from './wiki/actions'
import { secretCommandReason } from './secret-guard'
import { type SpendIo, refreshSpend, spendNow } from './spend'
import { cleanTemp } from './tmp'
import { checkWrite } from './write-check'

// ───── 面板 id（引擎要在這個檔案裡直接看到值，不能 import）─────

// 只有這一個面板：差異和解衝突都畫在它裡面（另開面板的話，焦點轉不過去，快捷鍵按不到）。
const PANE = 'soap-panel'
const PANE_ARGS: PaneOpenArgs = { id: PANE, title: PANEL_TITLE }

// ───── 狀態 ─────

// 看著的 Tab、有子分頁的 Tab 各自看的子分頁。舊版存的值（上層的 tools、db、spec，子分頁的 spec、tools）讀的時候換成現在的樣子：一律經過 readTabs。
const tab = atom({ plugin: 'soap-mods', key: 'tab' } as const, 'files')
const subTabs = atom({ plugin: 'soap-mods', key: 'subTabs' } as const, DEFAULT_SUB_TABS)
// shape：GitView、FilesView 改了樣子就換，熱重載後不沿用舊程式存的、缺欄位的值（同 wiki）。
const view = atom({ plugin: 'soap-mods', key: 'view' } as const, EMPTY, { shape: 'git-5' })
const showRemote = atom({ plugin: 'soap-mods', key: 'showRemote' } as const, false)
// branch 分頁資料夾的開合，key 是「l:路徑」或「r:路徑」；沒有的照預設。
const branchFolders = atom({ plugin: 'soap-mods', key: 'branchFolders' } as const, {})
// branch 分頁搜尋框裡的字，換分頁就清掉。
const branchQuery = atom({ plugin: 'soap-mods', key: 'branchQuery' } as const, '')
// log 分頁搜尋框裡的字，一樣換分頁就清掉。
const logQuery = atom({ plugin: 'soap-mods', key: 'logQuery' } as const, '')
// diff 分頁看的是第幾頁（從 0 開始）。
const filePage = atom({ plugin: 'soap-mods', key: 'filePage' } as const, 0)
const services = atom({ plugin: 'soap-mods', key: 'services' } as const, EMPTY_SERVICES)
const files = atom({ plugin: 'soap-mods', key: 'files' } as const, EMPTY_FILES, { shape: 'files-3' })
// Spec 子分頁：.soap/tasks 底下的 feature 清單，和點開的那份 plan.yaml。
const spec = atom({ plugin: 'soap-mods', key: 'spec' } as const, EMPTY_SPEC)

const shownSub = (t: TabId, subs: SubTabs) => (hasSubTabs(t) ? subs[t] : undefined)
// Wiki 子分頁：.soap/wiki 的頁面、勾了哪幾頁、Distill 的草稿，和打開的那頁或那份草稿。
// shape：WikiView 改了樣子（加欄位、改說明文字）就換；熱重載後整個 Wiki 狀態（勾選以外的畫面狀態、打開的頁面）從頭來，不沿用舊程式留下的值。
const wiki = atom({ plugin: 'soap-mods', key: 'wiki' } as const, EMPTY_WIKI, { shape: 'wiki-4' })
// 這段對話已經帶給 Claude 的頁面：每頁一段對話只送一次。
const wikiSent = atom({ plugin: 'soap-mods', key: 'wikiSent' } as const, NO_WIKI_SENT)
// Wiki 子分頁資料夾的開合，key 是資料夾路徑（含結尾的 /）；沒有的是打開。
const wikiFolders = atom({ plugin: 'soap-mods', key: 'wikiFolders' } as const, {})
const log = atom({ plugin: 'soap-mods', key: 'log' } as const, EMPTY_LOG)
// CI 分頁（GitLab）：分支清單、點開的分支的 pipeline、點開的 pipeline 的 job、點開的 job 的 log。shape 同 wiki。
const ci = atom({ plugin: 'soap-mods', key: 'ci' } as const, EMPTY_CI, { shape: 'ci-6' })
// MR 分頁（GitLab）：開著的 MR、點開的那個的狀態和建議。shape 同 wiki。
const mr = atom({ plugin: 'soap-mods', key: 'mr' } as const, EMPTY_MR, { shape: 'mr-3' })
// 蓋住分頁的畫面：差異、三欄合併或檔案內容，一次一個（cover.ts）。
const cover = atom({ plugin: 'soap-mods', key: 'cover' } as const, NO_COVER, { shape: 'cover-3' })
// 長的差異看到第幾頁，照地方（diffpage、wikidiff）記；換一份差異（id 不同）就從頭。
const diffPages = atom({ plugin: 'soap-mods', key: 'diffPages' } as const, {})
// 終端機開著的下拉選單（worktree、Wiki 的模型）的 key，一次一個；按了它以外的按鈕就收起來（見 renderPanel 的 press）。
const openMenu = atom({ plugin: 'soap-mods', key: 'openMenu' } as const, '')
// session 的資料夾：開始時記下來，之後每個分頁、每個沒給 cwd 的程序都用它。$.session.root() 會跟著 worktree、/cd 換地方
// （Claude 自己 EnterWorktree、worktree 裡的 subagent），面板不跟著跑：wiki、Git 都留在原本的資料夾。
// atom 撐過熱重載，模組變數撐過 /clear（狀態回到初始值，卻不發 session.start）。
const home = atom({ plugin: 'soap-mods', key: 'home' } as const, '')
let homeDir = ''

async function readTabs($: EngineInterface) {
  const [t, subs] = await Promise.all([read($, tab), read($, subTabs)])

  return normalizeTabs(t, subs)
}

// 把舊版存的 Tab、子分頁換成現在的樣子寫回去（session 開始、熱重載後，和換分頁前），之後存的都是新的。
// 子分頁整個換掉而不是 patch：patch 只蓋上新欄位，舊版的 key（Docs 以前記在 spec 底下、Tools 的 tools）會一直留著。
async function settleTabs($: EngineInterface) {
  const now = await readTabs($)
  const isSettled = (s: object) => Object.keys(s).length === Object.keys(now.subTabs).length && patch(s, now.subTabs) === s
  await Promise.all([
    update($, tab, t => (t === now.tab ? t : now.tab)),
    update($, subTabs, s => (isSettled(s) ? s : now.subTabs)),
  ])

  return now
}

const isSubShown = async <K extends keyof SubTabs>($: EngineInterface, id: K, sub: SubTabs[K]) => {
  const t = await readTabs($)

  return t.tab === id && t.subTabs[id] === sub
}

// 改一個物件 atom 的其中幾個欄位；改的欄位內容都沒變就不寫（patch），面板不會白白重畫。
// 引擎要看得出改的是哪個 atom，所以每個 atom 一個，不能寫成通用的。
async function setView($: EngineInterface, change: Partial<GitView>) {
  await update($, view, v => patch(v, change))
}

async function setLog($: EngineInterface, change: Partial<LogView>) {
  await update($, log, l => patch(l, change))
}

async function readFileCover($: EngineInterface) {
  return coverData(await read($, cover), 'file') ?? EMPTY_FILE_VIEW
}

async function setServices($: EngineInterface, change: Partial<ServicesView>) {
  await update($, services, s => patch(s, change))
}

// 換資料夾、改搜尋字時 ⋯ 選單收起來；回合結束重列同一個資料夾、重找同樣的字不收。
async function setFiles($: EngineInterface, change: Partial<FilesView>) {
  await update($, files, f => {
    const isMoved = (change.dir !== undefined && change.dir !== f.dir) || (change.query !== undefined && change.query !== f.query)

    return patch(f, isMoved ? { ...NO_FILE_MENU, ...change } : change)
  })
}

async function setSpec($: EngineInterface, change: Partial<SpecView>) {
  await update($, spec, s => patch(s, change))
}

async function setWiki($: EngineInterface, change: Partial<WikiView>) {
  await update($, wiki, w => patch(w, change))
}

async function setCi($: EngineInterface, change: Partial<CiView>) {
  await update($, ci, c => patch(c, change))
}

async function setMr($: EngineInterface, change: Partial<MrView>) {
  await update($, mr, m => patch(m, change))
}

// ───── 面板與焦點（ui/focus.ts） ─────

// session 開始時還沒有畫面接上（desktop 剛開 session、-p、SDK）就先不開面板（這時開，引擎會跳 no-surface 警告），
// 等 session.attach 再開。
let isOpenPending = false

// 把 Soap Panel 的焦點圈移到 key 那個按鈕上；Soap Panel 沒拿著鍵盤就算了（回 false）。
async function ringOn($: EngineInterface, key: string) {
  const r = await $.ui.focus({ requestId: PANE, key }).catch(() => undefined)

  return r !== undefined && !('deny' in r)
}

// 蓋上或換掉差異、合併時，捲回 Soap Panel 最上面從頭看。
async function scrollTop($: EngineInterface) {
  await $.ui.scroll({ in: PANE, to: 'start' }).catch(() => undefined)
}

function focusIo($: EngineInterface): FocusIo {
  return {
    findPane: async () => (await $.ui.panes()).find(p => p.id === PANE),
    focusPanel: () => $.ui.open({ ...PANE_ARGS, focus: true }),
    ringOn: key => ringOn($, key),
    now: () => $.clock.now(),
    after: (ms, fn) => $.clock.after(ms, () => void fn()),
    shownTab: async () => {
      const { tab: t, subTabs: subs } = await readTabs($)

      return { t, sub: shownSub(t, subs) }
    },
    refreshWhenShown: () => refreshWhenShown($),
  }
}

// ───── 給各分頁的 io ─────

async function pinHome($: EngineInterface) {
  const root = await $.session.root()
  await update($, home, () => root)

  return root
}

// 還沒記過（熱重載前的舊版沒存）就記下現在的。
async function homeOf($: EngineInterface) {
  if (homeDir === '') homeDir = (await read($, home)) || (await pinHome($))

  return homeDir
}

// 今天、這個月的花費讀 ~/.claude/projects 的對話紀錄（有設 CLAUDE_CONFIG_DIR 就用它）。
function spendIo($: EngineInterface): SpendIo {
  return {
    projectsDir: async () => {
      const [configDir, homeEnv, profileEnv] = await Promise.all([$.env.get('CLAUDE_CONFIG_DIR'), $.env.get('HOME'), $.env.get('USERPROFILE')])
      const userHome = homeEnv || profileEnv
      const claudeDir = configDir || (userHome ? `${userHome}/.claude` : '')

      return claudeDir === '' ? '' : `${claudeDir.replace(/[\\/]+$/, '')}/projects`
    },
    list: abs => $.fs.list(abs),
    read: (abs, offset, length) => $.fs.read(abs, { offset, length }),
    now: () => $.clock.now(),
  }
}

// 重算今天、這個月的花費，數字變了才重畫。
async function updateSpend($: EngineInterface) {
  const before = spendNow()
  await refreshSpend(spendIo($)).catch(() => undefined)
  const after = spendNow()
  if (after !== undefined && (before?.today !== after.today || before.month !== after.month)) $.ui.invalidate('ui.render')
}

// 各分頁的動作在自己的檔案裡（files/actions.ts…）：它們不能碰 $ 和 atom，這裡把要用的包成閉包給它們（io.ts）。
function baseIo($: EngineInterface): Io {
  return {
    root: () => homeOf($),
    list: abs => $.fs.list(abs),
    stat: abs => $.fs.stat(abs),
    readFile: abs => $.fs.read(abs),
    writeFile: (abs, text) => $.fs.write(abs, text),
    exists: abs => $.fs.exists(abs),
    run: async (argv, init) => $.process.run(argv, { ...init, cwd: init?.cwd ?? (await homeOf($)) }),
    osEnv: () => $.env.get('OS'),
    storeGet: key => $.store.get(key),
    storeSet: (key, value) => $.store.set(key, value),
    storeDelete: key => $.store.delete(key),
    now: () => $.clock.now(),
    after: (ms, fn) => $.clock.after(ms, () => void fn()),
    sleep: ms => $.clock.sleep(ms),
    toast: text => $.ui.toast(text),
    invalidate: () => $.ui.invalidate('ui.render'),
    submit: args => $.prompt.submit(args),
    scrollTop: () => scrollTop($),
    scrollTo: key => $.ui.scroll({ in: PANE, to: { key }, block: 'start' }).then(() => undefined, () => undefined),
    ringOn: key => ringOn($, key),
    leaveRow: rowKey => leaveRow(focusIo($), rowKey),
  }
}

// ───── Git 分頁 ─────

function gitIo($: EngineInterface): GitIo {
  const io: GitIo = {
    ...baseIo($),
    getView: () => read($, view),
    setView: change => setView($, change),
    getLog: () => read($, log),
    setLog: change => setLog($, change),
    updateLog: fn => update($, log, fn),
    getLogQuery: () => read($, logQuery),
    setLogQuery: text => update($, logQuery, () => text),
    getCover: () => read($, cover),
    updateCover: fn => update($, cover, fn),
    getSubTabs: async () => (await readTabs($)).subTabs,
    getOpenMenu: () => read($, openMenu),
    copy: args => $.ui.copy(args),
    closeCover: () => closeCover($),
    refresh: () => refresh(io),
  }

  return io
}

// 回合結束、每 GIT_REFRESH_MS、Soap Panel 被切到前面時呼叫：Git 分頁重讀 git，Services 分頁重掃；Soap Panel 不在前面就不讀。
async function refreshWhenShown($: EngineInterface) {
  const t = (await readTabs($)).tab
  if ((t !== 'git' && t !== 'services') || !(await isPaneShown(focusIo($)))) return
  await (t === 'git' ? refresh(gitIo($)) : loadServices($))
}

// ───── Services 分頁 ─────

function servicesIo($: EngineInterface): ServicesIo {
  return { ...baseIo($), setServices: change => setServices($, change) }
}

// Services 分頁要的：掃程序，和照 repo 分組用的那排 repo（只重找 repo，不讀狀態、分支）。
const loadServices = ($: EngineInterface) => Promise.all([refreshServices(servicesIo($)), refreshRepoList(gitIo($))])

// ───── Files 分頁 ─────

function filesIo($: EngineInterface): FilesIo {
  return {
    ...baseIo($),
    getFiles: () => read($, files),
    setFiles: change => setFiles($, change),
    updateFiles: fn => update($, files, fn),
    getFileCover: () => readFileCover($),
    showFileCover: shown => update($, cover, c => showCover(c, 'file', shown)),
    updateCover: fn => update($, cover, fn),
  }
}

// ───── Docs 分頁 ─────

function specIo($: EngineInterface): SpecIo {
  return { ...baseIo($), getSpec: () => read($, spec), setSpec: change => setSpec($, change) }
}

// Docs 分頁看得到的子分頁：計劃或 wiki。
const reloadDocsTab = ($: EngineInterface, sub: DocsSubTab) => (sub === 'wiki' ? reloadWiki(wikiIo($)) : reloadSpec(specIo($)))

// 回合結束：Claude 可能寫了新的計劃、wiki 頁面，改了打開的那份。Docs 分頁開著就重讀看得到的那個。
async function reloadDocsWhenShown($: EngineInterface) {
  const { tab: t, subTabs: subs } = await readTabs($)
  if (t === 'docs') await reloadDocsTab($, subs.docs)
}

// ───── Wiki 子分頁 ─────

function wikiIo($: EngineInterface): WikiIo {
  return {
    ...baseIo($),
    getWiki: () => read($, wiki),
    setWiki: change => setWiki($, change),
    updateWikiSent: fn => update($, wikiSent, fn),
    fill: input => $.prompt.fill(input),
    fork: request => $.model.fork(request),
    complete: (request, options) => $.model.complete(request, options),
    messages: () => $.session.messages(),
    sessionModel: () => $.session.model(),
    sessionId: () => $.session.id(),
    append: args => $.session.append(args),
  }
}

// ───── Git 的 CI 子分頁（GitLab） ─────

function ciIo($: EngineInterface): CiIo {
  return { ...baseIo($), getCi: () => read($, ci), setCi: change => setCi($, change), fetch: (url, init) => $.http.fetch(url, init) }
}

// 看到 CI 子分頁：先找 repo（看的是選中的那個；Git 分頁的狀態、分支由它自己的重讀負責），再讀看得到的那層。
async function loadCi($: EngineInterface) {
  await refreshRepoList(gitIo($))
  await refreshCi(ciIo($))
}


// ───── Git 的 MR 子分頁（GitLab） ─────

function mrIo($: EngineInterface): MrIo {
  return { ...baseIo($), getMr: () => read($, mr), setMr: change => setMr($, change), fetch: (url, init) => $.http.fetch(url, init) }
}

// 看到 MR 子分頁：同 CI，先找 repo 再讀看得到的那層。
async function loadMr($: EngineInterface) {
  await refreshRepoList(gitIo($))
  await refreshMr(mrIo($))
}

// CI、MR 子分頁看得到時才定時重讀；跑完了的 pipeline、job 不再問，沒在跑的隔久一點（refreshCi、refreshMr 的 isTimer）。
async function refreshGitLabWhenShown($: EngineInterface) {
  const { tab: t, subTabs: subs } = await readTabs($)
  if (t !== 'git' || (subs.git !== 'ci' && subs.git !== 'mr') || !(await isPaneShown(focusIo($)))) return
  if (subs.git === 'ci') await refreshCi(ciIo($), { isTimer: true })
  else await refreshMr(mrIo($), { isTimer: true })
}

// 換 repo：Git 分頁重讀；CI、MR 不管開著沒都清掉上一個 repo 的，開著就從新 repo 的清單重讀。
async function selectRepoTab($: EngineInterface, name: string) {
  await Promise.all([selectRepo(gitIo($), name), clearCi(ciIo($)), clearMr(mrIo($))])
  if (await isSubShown($, 'git', 'ci')) await loadBranches(ciIo($))
  if (await isSubShown($, 'git', 'mr')) await loadMrList(mrIo($))
}

// ───── 蓋住分頁的畫面 ─────

// 關掉差異、合併、檔案內容，回到分頁：合併選到一半的結果放掉（檔案沒動過，下次打開從頭選），
// 讀到一半的檔案內容晚到也不寫。沒開著就不寫，免得白白重畫。
async function closeCover($: EngineInterface) {
  resetMerge(gitIo($))
  dropFileRead()
  await update($, cover, c => (c.kind === 'none' ? c : NO_COVER))
}

// 回合結束：Claude 可能改了檔案。Files 分頁開著就重列（有搜尋就重新走一遍再找），開著檔案內容就重讀。
async function reloadFilesWhenShown($: EngineInterface) {
  if ((await readTabs($)).tab === 'files') await reloadShownFiles(filesIo($))
}

// ───── 換分頁 ─────

// 換分頁（上層 Tab 或子分頁）時清掉的東西：錯誤訊息、待確認的按鈕、branch、log 和 Files 的搜尋
// （連 Files 的 ⋯ 選單）、log 點開的 commit（回來時是整個 commit 列表）。
async function leaveTab($: EngineInterface) {
  disarm(baseIo($))
  await Promise.all([setView($, NO_MESSAGES), update($, branchQuery, () => ''), clearLogQuery(gitIo($)), clearFilesQuery(filesIo($)), setLog($, NO_COMMIT)])
}

async function selectTab($: EngineInterface, id: TabId) {
  const { subTabs: subs } = await settleTabs($)
  await Promise.all([update($, tab, () => id), leaveTab($)])
  loadTab($, id, subs)
}

// 讀這個 Tab（和它看著的子分頁）要的資料，不等它讀完：Services 的掃描要一秒左右，先畫「掃描中」或舊清單。
function loadTab($: EngineInterface, id: TabId, subs: SubTabs) {
  if (id === 'files') void reloadFiles(filesIo($)).catch(() => undefined)
  if (id === 'docs') void reloadDocsTab($, subs.docs).catch(() => undefined)
  if (id === 'services') void loadServices($).catch(() => undefined)
  if (id === 'git') void refresh(gitIo($)).catch(() => undefined)
  if (id === 'git' && subs.git === 'ci') void loadCi($).catch(() => undefined)
  if (id === 'git' && subs.git === 'mr') void loadMr($).catch(() => undefined)
}

// 已經為哪個 session 讀過看著的 Tab。畫的時候看到 id 換了就讀一次：剛開始的第一次畫，
// 和 /clear 之後（換了 session id、狀態回到初始值，卻不發 session.start，不讀的話 Files 會一直停在讀取中）。
let loadedSession: string | undefined

function loadTabOnce($: EngineInterface, id: TabId, subs: SubTabs, session: string) {
  if (session === loadedSession) return
  loadedSession = session
  loadTab($, id, subs)
}

// 換子分頁。Git 的 log、CI、MR 不在看的時候不讀，換過來才讀；Docs 的（計劃、wiki）換過去就重讀它。
async function selectSubTab<T extends keyof SubTabs>($: EngineInterface, parent: T, id: SubTabs[T]) {
  const now = await settleTabs($)
  await Promise.all([update($, subTabs, () => ({ ...now.subTabs, [parent]: id })), leaveTab($)])
  if (parent === 'docs') await reloadDocsTab($, id as DocsSubTab)
  else if (id === 'log') await loadLog(gitIo($))
  else if (id === 'ci') await loadCi($)
  else if (id === 'mr') await loadMr($)
}

// branch 分頁的 log 按鈕：換到 log 分頁看那個分支，從最近的 LOG_PAGE 筆開始。
// 按目前分支那列就是回到「跟著目前分支」，之後切分支 log 也跟著換。
async function viewLog($: EngineInterface, branch: GitBranch) {
  dropLog()
  await update($, log, () => ({ ...EMPTY_LOG, ref: branch.isCurrent ? '' : branchRef(branch) }))
  await selectSubTab($, 'git', 'log')
}

function actionsFor($: EngineInterface, surface: RenderSurface): Actions {
  return {
    selectTab: id => selectTab($, id),
    selectSubTab: (parent, id) => selectSubTab($, parent, id),
    selectRepo: name => selectRepoTab($, name),
    selectWorktree: root => selectWorktree(gitIo($), root),
    readWorktreeMenu: () => readWorktreeMenu(gitIo($)),
    toggleMenu: (key, isOpen) => update($, openMenu, openKey => (isOpen ? key : openKey === key ? '' : openKey)),
    openDiff: path => openDiff(gitIo($), path),
    openMerge: path => openMerge(gitIo($), path),
    showFilePage: page => update($, filePage, () => page),
    deleteChange: file => changeFile(gitIo($), file, 'delete'),
    rollbackChange: file => changeFile(gitIo($), file, 'rollback'),
    searchBranches: text => update($, branchQuery, () => text),
    toggleRemote: () => update($, showRemote, open => !open),
    toggleBranchFolder: (key, isOpen) => update($, branchFolders, folders => ({ ...folders, [key]: isOpen })),
    switchBranch: (name, isRemote) => switchBranch(gitIo($), name, isRemote),
    deleteBranch: (name, isRemote) => deleteBranch(gitIo($), name, isRemote),
    syncBranches: kind => syncBranches(gitIo($), kind),
    viewLog: branch => viewLog($, branch),
    copyBranchName: name => copyBranchName(gitIo($), name, surface),
    searchLog: text => searchLog(gitIo($), text),
    showLogPage: page => loadLog(gitIo($), { isFresh: false, page }),
    showDiffPage: async (place, id, page) => {
      await update($, diffPages, before => ({ ...before, [place]: { id, page } }))
      await scrollTop($)
    },
    openCommit: commit => openCommits(gitIo($), [commit]),
    toggleRangePick: () => update($, log, before => ({ ...before, isPicking: !before.isPicking, rangeStart: '' })),
    pickRange: commit => pickRange(gitIo($), commit),
    closeCommit: () => setLog($, NO_COMMIT),
    openCommitDiff: (commits, file, files) => openCommitDiff(gitIo($), commits, file, files),
    stepDiffFile: step => stepDiffFile(gitIo($), step),
    closeCover: () => closeCover($),
    abortOp: () => abortOp(gitIo($)),
    cancelAbort: () => disarm(baseIo($)),
    continueOp: () => continueOp(gitIo($)),
    // 不等它做完：停掉、重跑要好幾秒，按鈕先換成「Stopping…」。
    runServiceAction: (service, action) => void runServiceAction(servicesIo($), service, action),
    dismissServiceError: () => setServices($, { actionError: '' }),
    openDir: dir => loadFiles(filesIo($), dir),
    openFile: path => Promise.all([setFiles($, NO_FILE_MENU), showFile(filesIo($), path)]),
    stepFile: step => stepFile(filesIo($), step),
    searchFiles: text => searchFiles(filesIo($), text),
    toggleFileMenu: path => toggleFileMenu(filesIo($), path),
    revealFile: path => revealFile(filesIo($), path),
    deleteFile: path => deleteFile(filesIo($), path),
    openShownFile: () => openShownFile(filesIo($)),
    openSpec: name => openSpec(specIo($), name),
    closeSpec: () => closeSpec(specIo($)),
    doSpec: () => doSpec(specIo($)),
    deleteSpec: name => deleteSpec(specIo($), name),
    toggleWikiPage: path => toggleWikiPage(wikiIo($), path),
    uncheckAllWikiPages: () => uncheckAllWikiPages(wikiIo($)),
    mentionPath: path => mentionPath(wikiIo($), path),
    toggleWikiFolder: (path, isOpen) => update($, wikiFolders, folders => ({ ...folders, [path]: isOpen })),
    openWikiPage: path => openWikiPage(wikiIo($), path),
    closeWiki: () => closeWiki(wikiIo($)),
    deleteWikiFile: path => deleteWikiFile(wikiIo($), path),
    openWikiDraft: id => openWikiDraft(wikiIo($), id),
    acceptWikiDraft: () => settleWikiDraft(wikiIo($), true),
    discardWikiDraft: () => settleWikiDraft(wikiIo($), false),
    // 不等它做完：Claude 要想一陣子，按鈕先換成「Summarizing…」。
    distillWiki: () => void distillWiki(wikiIo($)).catch(() => undefined),
    sendWikiPages: () => sendWikiPages(wikiIo($)),
    selectWikiModel: model => selectWikiModel(wikiIo($), model),
    searchCi: text => searchCi(ciIo($), text),
    showCiPage: async page => {
      await showCiPage(ciIo($), page)
      await scrollTop($)
    },
    openCiRef: ref => openRef(ciIo($), ref),
    closeCiRef: () => closeRef(ciIo($)),
    openPipeline: pipeline => openPipeline(ciIo($), pipeline),
    closeCiPipeline: () => closePipeline(ciIo($)),
    openCiJob: job => openJob(ciIo($), job),
    closeCiJob: () => closeJob(ciIo($)),
    refreshCi: () => pressRefreshCi(ciIo($)),
    saveCiToken: text => saveCiToken(ciIo($), text),
    toggleCiToken: isOpen => toggleCiToken(ciIo($), isOpen),
    retryCiPipeline: () => retryCiPipeline(ciIo($)),
    openCiLink: url => openCiLink(ciIo($), url),
    actOnCiJob: (job, kind) => actOnJob(ciIo($), job, kind),
    openMr: iid => openMr(mrIo($), iid),
    closeMr: () => closeMr(mrIo($)),
    refreshMr: () => pressRefreshMr(mrIo($)),
    approveMr: isApprove => approveMr(mrIo($), isApprove),
    mergeMr: () => mergeMr(mrIo($)),
    applyMrSuggestion: suggestion => applySuggestion(mrIo($), suggestion),
    toggleMrResolved: () => toggleMrResolved(mrIo($)),
    openMrLink: url => openMrLink(mrIo($), url),
    editChunks: edit => editChunks(gitIo($), edit),
    jumpConflict: step => jumpConflict(gitIo($), step),
    takeSide: side => takeSide(gitIo($), side),
    applyMerge: () => applyMerge(gitIo($)),
    askClaude: () => askClaude(gitIo($)),
    openMergeFile: () => openMergeFile(gitIo($)),
    focusInput: key => focusInput(focusIo($), key),
  }
}

// ───── 事件 ─────

const asText = (v: unknown) => (typeof v === 'string' ? v : '')

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // 先開面板（畫「Loading…」），看著的 Tab 的資料等第一次畫時在背景讀（loadTabOnce），不擋住 session 開始。
    isOpenPending = e.surface === null
    if (!isOpenPending) void $.ui.open(PANE_ARGS)
    $.clock.every(FOCUS_WATCH_MS, () => void focusWhenShown(focusIo($)))
    // 用量直接跟引擎拿（不花錢），這裡只負責讓重置倒數每分鐘重畫一次。
    // 今天、這個月的花費也一起重算（只讀新寫的部分）：別的對話花的錢這段對話不會收到通知。
    $.clock.every(USAGE_TICK_MS, () => {
      $.ui.invalidate('ui.render')
      void updateSpend($)
    })
    void updateSpend($)
    $.clock.every(GIT_REFRESH_MS, () => void refreshWhenShown($).catch(() => undefined))
    $.clock.every(CI_REFRESH_MS, () => void refreshGitLabWhenShown($).catch(() => undefined))
    // 熱重載前存的上層 tools、db（換成 services）、spec（換成 docs）。
    void settleTabs($).catch(() => undefined)
    homeDir = await pinHome($)
    // 不等它。
    void cleanTemp(baseIo($)).catch(() => undefined)
    void forgetOldSecrets(baseIo($)).catch(() => undefined)

    return next(e)
  })

  // 畫面接上了（名冊已加進它），開始時沒開成的面板現在開。
  on('session.attach', async ($, e, next) => {
    const r = await next(e)
    if (isOpenPending) {
      isOpenPending = false
      void $.ui.open(PANE_ARGS)
    }

    return r
  })

  // 用量視窗動了一整個百分點、context 或花費變了，就重畫底部的用量。
  on('session.measure', ($, e, next) => {
    $.ui.invalidate('ui.render')
    if (e.changed.includes('cost')) void updateSpend($)

    return next(e)
  })

  // /soap-mods:open 是 skills/open 這個檔案寫的指令（desktop app 還沒開始對話就列得出來），
  // 這裡接下來直接開面板，不交給 Claude。引擎可能不帶外掛名稱前綴，兩個名字都接。
  for (const command of ['soap-mods:open', 'open']) {
    on('command.run', { command }, async $ => {
      const t = await readTabs($)
      loadTab($, t.tab, t.subTabs)
      await $.ui.open(PANE_ARGS)

      return { text: 'Soap Panel opened.' }
    })
  }

  // 每個回合結束後，檔案可能已經變了，看得到的就順手更新。不等它讀完，免得擋住回合結束；讀不到就維持舊畫面。
  on('turn.complete', ($, e, next) => {
    void refreshWhenShown($).catch(() => undefined)
    void reloadFilesWhenShown($).catch(() => undefined)
    void reloadDocsWhenShown($).catch(() => undefined)

    return next(e)
  })

  // Bash 碰到面板存的機密（GitLab token，和拿掉的分頁留下的）就擋下（secret-guard.ts）。
  // 工具的輸入照字串讀：引擎沒在 .claude-plugin/types 放 claude-code-tools 時它的型別是 unknown。
  on('tool.call', { tool: 'Bash' }, ($, e, next) => {
    const reason = secretCommandReason(asText(e.command))

    return reason === '' ? next(e) : { deny: reason }
  })
  on('tool.call', { tool: 'Write' }, async ($, e, next) => checkWrite(baseIo($), asText(e.file_path), await next(e))).catch(($, e, next) => next(e))
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => checkWrite(baseIo($), asText(e.file_path), await next(e))).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const [tabs, gitView, isRemoteOpen, openBranchFolders, branchSearch, shownFilePage, servicesView, filesView, specView, wikiView, openWikiFolders, ciView, mrView, logView, logSearch, shownCover, wikiSentRecord, shownDiffPages, openMenuKey, usage, now, session] = await Promise.all([
      readTabs($),
      read($, view),
      read($, showRemote),
      read($, branchFolders),
      read($, branchQuery),
      read($, filePage),
      read($, services),
      read($, files),
      read($, spec),
      read($, wiki),
      read($, wikiFolders),
      read($, ci),
      read($, mr),
      read($, log),
      read($, logQuery),
      read($, cover),
      read($, wikiSent),
      read($, diffPages),
      read($, openMenu),
      // 讀不到用量就當作還沒有讀數，不要讓整個面板畫不出來。
      $.session.usage().catch(() => undefined),
      $.clock.now(),
      $.session.id().catch(() => ''),
    ])

    const { tab: activeTab, subTabs: subs } = tabs
    loadTabOnce($, activeTab, subs, session)
    const isWikiShown = activeTab === 'docs' && subs.docs === 'wiki'
    // 只有開著時才問：Files 的 ⋯ 選單（Show in Explorer 還是 Finder，問一次就記著）、Wiki 子分頁的模型選單。
    const [isOnWindows, wikiModel] = await Promise.all([filesView.menu !== '' && isWindows(baseIo($)), isWikiShown ? currentModel(wikiIo($)) : ('' as const)])
    // 這段對話送過的頁面。
    const sentPages = wikiSentRecord.conversation === session ? wikiSentRecord.pages : []
    const shownSubTab = shownSub(activeTab, subs)
    const focus = focusIo($)
    const tree = renderPanel(
      $.ui.resolve(e),
      {
        surface: e.surface,
        bodyRows: e.props.scroll.bodyRows,
        bodyColumns: e.props.bodyColumns,
        tab: activeTab,
        subTabs: subs,
        view: gitView,
        showRemote: isRemoteOpen,
        branchFolders: openBranchFolders,
        branchQuery: branchSearch,
        filePage: shownFilePage,
        diffPages: shownDiffPages,
        syncing: syncingNow(),
        switching: switchingNow(),
        services: servicesView,
        files: filesView,
        isWindows: isOnWindows,
        spec: specView,
        wiki: wikiView,
        wikiFolders: openWikiFolders,
        currentModel: wikiModel,
        wikiSent: sentPages,
        isDistilling: distilling(),
        ci: ciView,
        ciSaving: ciSavingNow(),
        ciActing: ciActingNow(),
        ciRefreshing: ciRefreshingNow(),
        mr: mrView,
        mrActing: mrActingNow(),
        mrRefreshing: mrRefreshingNow(),
        servicePending: pendingServices(),
        armed: armedNow(),
        flashed: flashedNow(),
        log: logView,
        logQuery: logSearch,
        cover: shownCover,
        isMergeBusy: mergeBusy(),
        usage: usage?.rateLimits ?? [],
        session: usage,
        spend: spendNow(),
        now,
        openMenu: openMenuKey,
      },
      actionsFor($, e.surface),
      (fn, ringKey) => {
        const pressAction = act(focus, fn, ringKey)

        // 按了開著的選單以外的（它的選項、別的按鈕、換分頁）就先收起來；按它自己是開合，交給它。
        return async pressEvent => {
          if (openMenuKey !== '' && pressEvent.element !== openMenuKey) await update($, openMenu, () => '')
          await pressAction(pressEvent)
        }
      },
    )
    checkPressed(focus, tree, now, activeTab, shownSubTab)
    checkCover(focus, shownCover.kind, now, activeTab, shownSubTab)

    return tree
  })
}
