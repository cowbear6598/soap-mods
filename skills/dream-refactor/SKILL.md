---
name: dream-refactor
description: Refactor the whole project without changing its core or business logic — aim for 100x faster execution, 100x less memory, and code a middle-school student can read and understand quickly. Use only when explicitly invoked.
disable-model-invocation: true
---

# Dream Refactor

Refactor the whole project toward four goals, keeping what it does exactly the same. Report in the language the user writes to you in.

1. **Speed** — aim for 100x faster execution.
2. **Memory** — aim for 100x less memory.
3. **Readability** — a middle-school student can read any file and quickly get what it does.
4. **Simplicity** — a middle-school student can understand how the pieces fit together.

100x is the target, not a number to claim. Measure before and after, and report the real multiplier — even if it is 1.3x.

## Priority

When goals conflict: **safety > readability (incl. simplicity) > speed > memory**.

- Safety = behavior unchanged (see the hard rule below) and no new security holes.
- A speed or memory win that makes the code harder to read is skipped.
- Speed and memory changes only go to hot paths that the Phase 0 measurements show matter. Everywhere else, only simplify and improve readability.

## Hard rule — do not touch core / business logic

Core logic = what the product decides and produces: business rules, calculations, data formats, public APIs, CLI flags, config keys, file/DB/network formats, user-visible text and behavior.

- Same inputs → same outputs, same side effects, same errors the user can see.
- You may change *how* it is computed (algorithm, data structure, caching, layout of the code), never *what* is computed.
- When unsure whether something is core logic, leave it and list it under 跳過.

## Phase 0 — Baseline

1. Scope = the whole repository (a narrower path the user passes wins). Skip vendored, generated, lock and build output files. Preserve unrelated uncommitted user changes.
2. Map the project. If `.codegraph/` exists, use `codegraph_explore` for entry points, hot paths and module dependencies; otherwise read the entry points and grep.
3. Write down the core logic list (files/functions that hold business rules) — this is the freeze list for every agent.
4. Run the existing test suite and record the result. If it fails before you start, note which tests and keep that set as the baseline.
5. Measure speed and memory on the real entry points (startup, the main commands/requests, the heaviest code path): wall time and peak memory (e.g. `/usr/bin/time -l`, `hyperfine`, the language's profiler). Put any throwaway benchmark scripts in the scratchpad, not the repo.

## Phase 1 — Review (4 agents in parallel)

Launch all four with the Agent tool in a single message, each with the scope, the freeze list, the baseline numbers and one angle below. Agents only review; they do not edit. Each returns findings as `file`, `line`, a one-line `summary`, and the expected gain.

### Speed — `opus`

Only the measured hot paths. Wrong algorithm or data structure (O(n²) → O(n), list scans → maps/sets), repeated I/O or computation that can be cached or batched, sequential work that can run in parallel, blocking work on startup that can be lazy, needless serialization/copies, chatty network or DB calls (N+1).

### Memory — `opus`

Only the measured hot paths. Loading whole files/datasets where streaming works, unbounded caches and buffers, duplicated copies of the same data, closures or listeners keeping large scopes alive, leaks (never-removed listeners, timers, global maps), oversized structures where a smaller representation works, heavy dependencies imported for one small function.

### Readability — `sonnet`

Names a middle-school student would not get (abbreviations, jargon, `data2`, `tmp`, `mgr`) → plain words that say what it is. Long functions → short ones that each do one thing. Deep nesting → guard clauses and early returns. Clever one-liners → plain steps. Magic numbers → named constants. Comments that restate the code → delete; non-obvious *why* → one short plain-language comment.

### Simplicity — `sonnet`

Layers that only pass calls through, abstractions with one implementation, config for things that never change, copy-paste with slight variation → one shared function, dead code and unused exports/files/dependencies, files split so thin you must open five to follow one idea (merge) or so big they hold unrelated ideas (split). Aim for a folder layout where the name tells you what is inside.

## Phase 2 — Apply

Dedup findings that point at the same line or mechanism. Read the code each finding points at yourself and decide; every finding ends as one of:

- **Fix now** — any size; a bigger rewrite is not a reason to defer.
- **跳過** — it would change core logic, it loses to a higher priority (e.g. a speedup that hurts readability), the gain is too small, the current code is already clearer, or it is a false positive.

Order: simplicity and dead-code removal first (less code to optimize), then speed and memory, then readability.

## Phase 3 — Verify

1. Run the full test suite. Any test that passed at baseline and now fails → fix the refactor (never the test's expectation) or revert that change.
2. Re-run the Phase 0 measurements the same way. A change that made speed or memory worse with no readability win → revert it.
3. Check the freeze list is untouched in behavior (diff review of those files).

## Report

Bullets only, in the user's language. No follow-ups or questions.

```markdown
## 成效
- 速度：<entry point> <before> → <after>（<N>x）
- 記憶體：<entry point> <before> → <after>（<N>x）
- 程式碼：<files/lines before> → <after>

## 已完成
- `path:line` — what changed

## 跳過
- `path:line` — finding: why skipped
```
