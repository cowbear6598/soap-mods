// 今天、這個月花了多少：跟 status line 的 calc-monthly-cost.py 一樣，加總 ~/.claude/projects 底下每個對話 jsonl 的 usage。
// 不同的地方：同一個回應（message.id）只算一次（一個回應會寫好幾行、resume 的對話會整段抄一份），價目照模型 id 對。
// 檔案很大，所以只讀這個月改過的檔、每個檔記著讀到哪個位元組，下次只讀後面新寫的。

import type { FsEntry } from 'claude-code'

import { coalesce } from './latest'

export type SpendIo = {
  // ~/.claude/projects（有設 CLAUDE_CONFIG_DIR 就是它底下的）；讀不到是 ''。
  projectsDir: () => Promise<string>
  list: (abs: string) => Promise<FsEntry[]>
  // 從 offset 開始讀最多 length 個位元組的文字。
  read: (abs: string, offset: number, length: number) => Promise<string>
  now: () => Promise<number>
}

export type Spend = { today: number; month: number }

// 一次最多讀這麼多位元組（引擎的上限是 4 MiB）。
const CHUNK = 4 * 1024 * 1024

// 每百萬 token 的美元：輸入、輸出、讀快取；寫快取是輸入的 1.25 倍（5 分鐘）、2 倍（1 小時）。
// 照 platform.claude.com/docs/en/about-claude/pricing（2026-12-01 對過）。照 id 開頭對，前面的先對；對不到的用 Opus 5.5 的價。
type Price = { input: number; output: number; cacheRead: number }
const PRICES: [string, Price][] = [
  ['claude-fable-5-2', { input: 8, output: 40, cacheRead: 0.2 }],
  ['claude-mythos-5-2', { input: 8, output: 40, cacheRead: 0.2 }],
  ['claude-fable-5-1', { input: 10, output: 50, cacheRead: 0.25 }],
  ['claude-mythos-5-1', { input: 10, output: 50, cacheRead: 0.25 }],
  ['claude-fable-5', { input: 10, output: 50, cacheRead: 1 }],
  ['claude-mythos-5', { input: 10, output: 50, cacheRead: 1 }],
  ['claude-opus-5-5', { input: 4, output: 20, cacheRead: 0.2 }],
  ['claude-opus-4-1', { input: 15, output: 75, cacheRead: 1.5 }],
  ['claude-opus-4-2025', { input: 15, output: 75, cacheRead: 1.5 }],
  ['claude-opus', { input: 5, output: 25, cacheRead: 0.5 }],
  ['claude-sonnet-5-5', { input: 2, output: 10, cacheRead: 0.1 }],
  ['claude-sonnet-5', { input: 2, output: 10, cacheRead: 0.2 }],
  ['claude-sonnet', { input: 3, output: 15, cacheRead: 0.3 }],
  ['claude-haiku-5-5', { input: 0.1, output: 0.5, cacheRead: 0.01 }],
  ['claude-haiku', { input: 1, output: 5, cacheRead: 0.1 }],
]
const FALLBACK_PRICE: Price = { input: 4, output: 20, cacheRead: 0.2 }
// Haiku 5.5 的 prompt（輸入加快取讀寫）超過 100K token，整個請求改用這個價。
const HAIKU_5_5_LONG: Price = { input: 0.5, output: 2.5, cacheRead: 0.05 }
const HAIKU_5_5_LONG_FROM = 100_000
// fast mode 是一般價的 2 倍（有 fast mode 的模型都是）。
const FAST_MULTIPLIER = 2
// web search 每次 $0.01（$10／1000 次）。
const WEB_SEARCH_USD = 0.01

const modelId = (model: string) => model.replace(/^(us|eu|global|apac)\.anthropic\./, '').replace(/^anthropic\./, '')

export function priceOf(model: string): Price {
  const id = modelId(model)

  return PRICES.find(([prefix]) => id.startsWith(prefix))?.[1] ?? FALLBACK_PRICE
}

type Usage = {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number }
  server_tool_use?: { web_search_requests?: number }
  speed?: string
}

export function costOf(model: string, u: Usage) {
  const n = (v: number | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  // 新格式分開記 5 分鐘、1 小時的快取寫入；舊格式只有總數，當作 5 分鐘。
  const c = u.cache_creation
  const write5m = c === undefined ? n(u.cache_creation_input_tokens) : n(c.ephemeral_5m_input_tokens)
  const write1h = c === undefined ? 0 : n(c.ephemeral_1h_input_tokens)
  const input = n(u.input_tokens)
  const cacheRead = n(u.cache_read_input_tokens)
  const isLongHaiku = modelId(model).startsWith('claude-haiku-5-5') && input + cacheRead + write5m + write1h > HAIKU_5_5_LONG_FROM
  const p = isLongHaiku ? HAIKU_5_5_LONG : priceOf(model)
  const speed = u.speed === 'fast' ? FAST_MULTIPLIER : 1
  const tokens =
    (input * p.input + n(u.output_tokens) * p.output + cacheRead * p.cacheRead + write5m * p.input * 1.25 + write1h * p.input * 2) / 1_000_000

  return tokens * speed + n(u.server_tool_use?.web_search_requests) * WEB_SEARCH_USD
}

// 本地時間的日期：「2026-12-01」。
function dayOf(ms: number) {
  const d = new Date(ms)
  const pad = (v: number) => String(v).padStart(2, '0')

  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// 每個回應算一次：message.id → 那天、花多少。檔案讀到哪裡：路徑 → 讀過的位元組。
type Seen = Map<string, { day: string; usd: number }>
let seen: Seen = new Map()
let offsets = new Map<string, number>()
// 只看這個月起改過的檔；換月份就重來。
let month = ''
let latest: Spend | undefined

// 一行 jsonl 裡有 usage 的回應，記進 seen（同一個 id 第二次出現不算）。
export function addLine(into: Seen, line: string) {
  if (!line.includes('"usage"')) return
  let row: unknown
  try {
    row = JSON.parse(line)
  } catch {
    return
  }
  if (typeof row !== 'object' || row === null) return
  const { timestamp, message, requestId } = row as { timestamp?: unknown; message?: unknown; requestId?: unknown }
  if (typeof timestamp !== 'string' || typeof message !== 'object' || message === null) return
  const { id, model, usage } = message as { id?: unknown; model?: unknown; usage?: unknown }
  if (typeof usage !== 'object' || usage === null) return
  const ms = Date.parse(timestamp)
  if (Number.isNaN(ms)) return
  const key = typeof id === 'string' ? id : typeof requestId === 'string' ? requestId : `${timestamp}:${line.length}`
  if (into.has(key)) return
  into.set(key, { day: dayOf(ms), usd: costOf(typeof model === 'string' ? model : '', usage as Usage) })
}

// 從 offsets 記的位置讀到檔尾，只處理完整的行；回傳讀到哪個位元組。
async function readNew(io: SpendIo, abs: string, from: number, size: number) {
  let at = from
  while (at < size) {
    const text = await io.read(abs, at, CHUNK)
    if (text === '') break
    const end = text.lastIndexOf('\n')
    if (end === -1) {
      // 還沒寫完的最後一行：下次再讀。比一塊還長的一行跳過（下一行開頭會解析失敗，不算）。
      if (size - at <= CHUNK) break
      at += CHUNK
      continue
    }
    const whole = text.slice(0, end + 1)
    for (const line of whole.split('\n')) addLine(seen, line)
    at += new TextEncoder().encode(whole).length
  }

  return at
}

async function scan(io: SpendIo) {
  const [dir, now] = await Promise.all([io.projectsDir(), io.now()])
  if (dir === '') return
  const today = dayOf(now)
  const thisMonth = today.slice(0, 7)
  if (thisMonth !== month) {
    month = thisMonth
    seen = new Map()
    offsets = new Map()
  }
  const start = new Date(now)
  const monthStart = new Date(start.getFullYear(), start.getMonth(), 1).getTime()

  const projects = (await io.list(dir)).filter(e => e.kind === 'dir')
  const lists = await Promise.all(projects.map(p => io.list(`${dir}/${p.name}`).then(files => ({ p, files }), () => ({ p, files: [] }))))
  for (const { p, files } of lists) {
    for (const f of files) {
      if (f.kind !== 'file' || !f.name.endsWith('.jsonl') || f.mtimeMs < monthStart) continue
      const abs = `${dir}/${p.name}/${f.name}`
      // 檔案變短（被改寫過）就從頭讀；算過的回應照 id 不會重算。
      const from = Math.min(offsets.get(abs) ?? 0, f.size)
      if (from === f.size) continue
      offsets.set(abs, await readNew(io, abs, from, f.size).catch(() => from))
    }
  }

  let sumToday = 0
  let sumMonth = 0
  for (const { day, usd } of seen.values()) {
    if (!day.startsWith(thisMonth)) continue
    sumMonth += usd
    if (day === today) sumToday += usd
  }
  latest = { today: sumToday, month: sumMonth }
}

const scans = coalesce()

// 讀新寫的部分、重算；讀到一半又被叫就讀完再補讀一次。
export function refreshSpend(io: SpendIo) {
  return scans.run(() => scan(io))
}

// 上次算好的；還沒算過是 undefined。
export const spendNow = () => latest
