import type { FsEntry } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { costOf, refreshSpend, spendNow } from '../hooks/spend'

// 算到分：浮點數加總不會剛好。
const cents = (usd: number | undefined) => Math.round((usd ?? Number.NaN) * 100)

// 一行 jsonl：一個回應的 usage。
const row = (id: string, timestamp: string, model: string, usage: object) => `${JSON.stringify({ timestamp, message: { id, model, usage } })}\n`

test('costOf prices each model by its id: cache writes, cache reads, fast mode, long Haiku 5.5 prompts, web searches', () => {
  const million = { input_tokens: 1_000_000 }
  expect(costOf('claude-fable-5-2', million)).toBe(8)
  expect(costOf('claude-mythos-5-2', million)).toBe(8)
  expect(costOf('claude-fable-5-1', million)).toBe(10)
  expect(costOf('claude-opus-5-5', { output_tokens: 1_000_000 })).toBe(20)
  expect(costOf('claude-opus-4-1-20250805', million)).toBe(15)
  expect(costOf('us.anthropic.claude-sonnet-5-5', million)).toBe(2)
  // 5 分鐘寫入 1.25 倍、1 小時 2 倍；讀快取照各模型的價。
  expect(costOf('claude-opus-5-5', { cache_creation: { ephemeral_5m_input_tokens: 1_000_000, ephemeral_1h_input_tokens: 1_000_000 } })).toBe(5 + 8)
  expect(costOf('claude-opus-5-5', { cache_read_input_tokens: 1_000_000 })).toBe(0.2)
  // 舊格式只有總數：當作 5 分鐘。
  expect(costOf('claude-opus-5-5', { cache_creation_input_tokens: 1_000_000 })).toBe(5)
  expect(costOf('claude-opus-5-5', { input_tokens: 1_000_000, speed: 'fast' })).toBe(8)
  expect(cents(costOf('claude-haiku-5-5', { input_tokens: 100_000 }))).toBe(1)
  expect(cents(costOf('claude-haiku-5-5', { input_tokens: 200_000 }))).toBe(10)
  expect(cents(costOf('claude-opus-5-5', { server_tool_use: { web_search_requests: 3 } }))).toBe(3)
})

test('today and this month add up every session log once per response, skip last month, and read only what was appended', async () => {
  const now = new Date(2026, 11, 15, 12).getTime()
  const today = new Date(2026, 11, 15, 9).toISOString()
  const earlier = new Date(2026, 11, 3, 9).toISOString()
  const lastMonth = new Date(2026, 10, 28, 9).toISOString()
  const opus = (out: number) => ({ output_tokens: out })
  const files: Record<string, { text: string; mtimeMs: number }> = {
    '/h/.claude/projects/p/a.jsonl': {
      // 同一個回應寫了兩行（一個 content block 一行）：只算一次。
      text: row('m1', today, 'claude-opus-5-5', opus(100_000)) + row('m1', today, 'claude-opus-5-5', opus(100_000)) + row('m2', earlier, 'claude-opus-5-5', opus(50_000)),
      mtimeMs: now,
    },
    // resume 的對話把 m2 抄了一份，還有上個月的回應。
    '/h/.claude/projects/q/b.jsonl': {
      text: row('m2', earlier, 'claude-opus-5-5', opus(50_000)) + row('m0', lastMonth, 'claude-opus-5-5', opus(1_000_000)),
      mtimeMs: now,
    },
    // 這個月沒改過的檔不讀。
    '/h/.claude/projects/q/old.jsonl': { text: row('m9', today, 'claude-opus-5-5', opus(1_000_000)), mtimeMs: new Date(2026, 10, 20).getTime() },
  }
  const reads: string[] = []
  const bytes = (s: string) => new TextEncoder().encode(s)
  const entry = (name: string, kind: FsEntry['kind'], size = 0, mtimeMs = 0) => ({ name, kind, size, mtimeMs, isLink: false }) as FsEntry
  const io = {
    projectsDir: async () => '/h/.claude/projects',
    list: async (abs: string) =>
      abs === '/h/.claude/projects'
        ? [entry('p', 'dir'), entry('q', 'dir'), entry('x.txt', 'file')]
        : Object.entries(files)
            .filter(([path]) => path.startsWith(`${abs}/`))
            .map(([path, f]) => entry(path.slice(abs.length + 1), 'file', bytes(f.text).length, f.mtimeMs)),
    read: async (abs: string, offset: number, length: number) => {
      reads.push(`${abs}@${offset}`)

      return new TextDecoder().decode(bytes(files[abs]?.text ?? '').slice(offset, offset + length))
    },
    now: async () => now,
  }

  await refreshSpend(io)
  // m1 $2（100K 輸出 × $20/M）、m2 $1。
  expect(cents(spendNow()?.today)).toBe(200)
  expect(cents(spendNow()?.month)).toBe(300)
  expect(reads.some(r => r.includes('old.jsonl'))).toBe(false)

  // 寫到一半的最後一行等寫完再算；之後只從上次讀到的地方往後讀。
  const a = files['/h/.claude/projects/p/a.jsonl'] as { text: string }
  const before = bytes(a.text).length
  const next = row('m3', today, 'claude-opus-5-5', opus(50_000))
  a.text += next.slice(0, 20)
  reads.length = 0
  await refreshSpend(io)
  expect(cents(spendNow()?.today)).toBe(200)
  a.text += next.slice(20)
  await refreshSpend(io)
  expect(cents(spendNow()?.today)).toBe(300)
  expect(reads).toEqual([`/h/.claude/projects/p/a.jsonl@${before}`, `/h/.claude/projects/p/a.jsonl@${before}`])
})
