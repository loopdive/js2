---
id: 4365
title: "test262: `$262.agent` on the Prepared path — agents as generators over the realm's waiters"
status: in-progress
assignee: ttraenkler/claude-es2017-agent
sprint: current
created: 2026-08-11
updated: 2026-12-24
priority: medium
horizon: m
feasibility: hard
reasoning_effort: max
task_type: feature
area: test-runner
language_feature: test262-harness, atomics
goal: test-infrastructure
related: [1523, 1354, 3405, 4020, 4170, 8846, 8938]
origin: "2026-08-11 /harvest-errors of loopdive/js2wasm-baselines test262-current.jsonl (run 20260811-103533, gitHash 9268d5a5)"
---

# #4365 — `$262.agent` host object is absent, so every Atomics agent test dies at init

## TL;DR

**112 official failing tests** in the **default (JS-host)** lane fail with:

```
Cannot read properties of null (reading 'bind') [in __module_init()]
```

All 112 are in `built-ins/Atomics`. The failure is at **module init**, before
any test logic runs — the harness does something shaped like
`$262.agent.start.bind($262.agent)` and `$262.agent` is `null`.

## This is the successor to #4020 / #4170 — and evidence they are DONE

#4020 and #4170 are **duplicate issues** (identical title and body, both
`status: ready`, both filed by the 2026-08-01 harvest; #4020's body header even
reads `# #3973`, so this was a triple). Both describe a TS8010/8017
"can only be used in TypeScript files" rejection covering **112 Atomics** tests
plus 41 others.

That bucket is now **0 records** in the current baseline — the TypeScript-parse
rejection is fixed. #4020's own named sample,
`test262/test/built-ins/Atomics/notify/notify-zero.js`, now reads:

```
fail | runtime_error | Cannot read properties of null (reading 'bind') [in __module_init()]
```

Same 112 files, same count, next blocker. This satisfies #4020's own acceptance
criterion ("Whatever those tests then do … is recorded"), so **#4020 and #4170
should be closed** and the work continues here.

## Evidence

| Directory | Count |
|---|---|
| `built-ins/Atomics/waitAsync` | 53 |
| `built-ins/Atomics/wait` | 43 |
| `built-ins/Atomics/notify` | 16 |
| **Total** | **112** |

Samples:

- `test262/test/built-ins/Atomics/wait/negative-timeout-agent.js`
- `test262/test/built-ins/Atomics/waitAsync/poisoned-object-for-timeout-throws-agent.js`
- `test262/test/built-ins/Atomics/notify/count-defaults-to-infinity-undefined.js`

Cross-lane: **0** of the 112 pass in the standalone lane either — this is not a
host-only gap.

## Root cause

`$262.agent` is the test262 host hook for spawning **worker agents**
(`$262.agent.start`, `.broadcast`, `.getReport`, `.sleep`, `.monotonicNow`).
**#1523** (`status: done`) built the `$262` host object but evidently left
`agent` as `null` rather than implementing or omitting it — and the harness
dereferences it unconditionally at init.

## Implementation Plan (2026-12-24, slices 2 and 3 of `/home/user/lanes/es2017/plan-runtime-eval-agent.md` part B)

**Measured base** (`prepared-census.mts --harness real --jobs 2`, main `009190de2f`, 2026-12-24): of the 109 files
that call `$262.agent.start`, 0 pass. Every one throws at harness init: the runner puts the runtime shim (the
`$262` object) after the includes, and `atomicsHelper.js` reads `$262.agent.getReport` at its top level, so
`$262` is still undefined there; and `$262` has no `agent`.

**Design.** Agents run as generators inside the one program, in its one realm. The main program drives them.

| Piece | Module | Reuses | Notes |
|---|---|---|---|
| Harness order and parts | `tests/test262-original-harness.ts` `harnessSourceParts(meta, async, body)` | the existing part list | Only for a body that uses `$262.agent`: shim, agent runtime and the body's agent programs come before the includes. Every other test's assembly is unchanged. |
| Agent texts as programs | `tests/test262-agent-programs.ts` (new, runner side, outside `src/ir/eval/`) | TypeScript's parser | Each `$262.agent.start(T)` is a pattern: the literal parts of T around its substitutions. Each substitution becomes a parameter `__js2wasm_hole_k`, admitted only where a numeric literal reads as the same value. The broadcast callback becomes `function*`; every `Atomics.*` call yields first; `Atomics.wait`/`$262.agent.sleep` become `yield*` polls. A text this cannot write is left out, and its `start` throws a named TypeError. |
| Scheduler | `scripts/test262-agent-runtime.js` (new, plain JS) | the `evalScript` ReferenceError probe | Matches the run-time text against the patterns (hole = canonical non-negative Number or BigInt literal), runs agents round-robin at `broadcast`, `getReport`, `sleep` and every main-side Atomics call. Hang guards throw named errors. Without the private entries `$262.agent` stays absent. `scripts/test262-fyi-runtime.js` is untouched, so programs without agents do not change. |
| Waits and clock | `src/ir/program/dynamic-agent-waiters.ts` | the #8846 waiter list, `expireEarliest`, `agentHead`, `settleWaiters` | An agent's `Atomics.wait` is `Atomics.waitAsync` plus polls of `__js2wasm_agent_woken(promise)`, so `notify` counts and wakes agent waiters in FIFO order through the same list. `__js2wasm_agent_clock(ms)` advances the list's clock and times out every waiter whose deadline it passes (`expireEarliest` gains an optional bound). `__js2wasm_agent_scheduler(fn)` stores the scheduler in the head's new third element. |
| Main-side preemption | `src/ir/program/dynamic-atomics.ts` | `letAgentsRun` | Each Atomics function first calls the stored scheduler, only in a program that may hold waiters (`mayHoldWaiters`). |
| Entry recognition | `src/ir/functions/private-entries.ts` (#8987's table of js2's private functions) | the detach entry's lowering | The three agent entries are rows of the same table with one parameterised lowering, `agentEntry(name)`; the argument handling it shares with the detach entry is one helper, `firstOperand`. |

**Time.** `monotonicNow` reads `__js2wasm_agent_clock(1)`: each read takes a millisecond. The three files that use
`$262.agent` without `start` poll `monotonicNow` from `setTimeout(…, 0)` jobs while `Atomics.waitAsync` waiters time
out. On a clock that stands still they never end (measured: 3 census timeouts before this rule).

**Not in this issue:** `Atomics.waitAsync` inside agents (the 50 ES2024 files; their jobs would have to run at
scheduler points, slice B4); agents as separate realms (every agent shares the main realm; none of the 109 files
compares constructors across agents).

**Acceptance.**
- Correctness: on the 109 files, every file that passes agrees with Node running real worker-thread agents
  (`tests/issue-4365-262-agent.test.ts`), and changed programs fail where Node fails.
- 0 ES5 pass→not-pass on the 1,200-file sample; byte identity of the 805 `prepared-byte-identity` programs.
- Code quality: no duplicated entry lowering (rows of the one private-entry table), no second waiter list or clock, and the
  shared prelude unchanged. No file over its size budget.

## Result (2026-12-24, `prepared-census.mts --harness real --jobs 2`; base main `009190de2f`)

| Set | Base | Branch |
|---|---:|---:|
| 109 files that call `$262.agent.start` | 0 | 59 |
| of them ES2017 (`/home/user/lanes/es2017/es2017.txt`) | 0 / 42 | 42 / 42 |
| 51 other Atomics files (`waitAsync` or `atomicsHelper.js`) | 48 | 51 |
| ES5 sample, 1,200 files (`/home/user/lanes/s5.txt`) vs `w15/s5-base.jsonl` | — | 0 pass→not-pass |

- The 50 agent files that still fail are those whose agents call `Atomics.waitAsync` (ES2024): their texts are
  left out, so `$262.agent.start` throws `TypeError: $262.agent.start: no agent program was compiled for this
  text` at once. Next slice: run agent promise jobs at scheduler points.
- `prepared-byte-identity.mts`: 805 of 805 programs identical to main.
- Size: a `waitAsync` program without agents grows by 216 bytes (the head's third element and the scheduler check
  per Atomics call; `returns-result-object-value-is-promise-resolves-to-ok.js`, 249,934 → 250,150 bytes). Programs
  without waiters are unchanged.
- Node agreement: of the 59 files without `$DONE`, Node with worker-thread agents and the IR agree on 50 measured
  (the census ran out of time on the rest). `tests/issue-4365-262-agent.test.ts` pins four of them, plus two of
  them changed so that they must fail.

## Original scope note (2026-08-11)
## Scope decision needed

Two legitimate outcomes, and the cheap one should be evaluated first:

1. **Cheap (recommended first):** stop failing at *init*. A `null` `agent` that
   is dereferenced during module init turns a would-be `skip`/targeted failure
   into a hard crash for all 112. Making the harness degrade gracefully lets each
   test report its real status; some non-agent tests in these directories may
   then pass outright.
2. **Full:** implement `$262.agent` over real workers. That is a substantial
   piece of work and overlaps **#1354** (`spec-backlog-sharedarraybuffer-atomics`,
   `status: backlog`) and **#3405** (`jshost-atomics-i64-vec-bigint-bridge`,
   `status: ready`). Do not start it under this issue without a scoping decision.

## Acceptance criteria

- [ ] No test fails with `Cannot read properties of null (reading 'bind')` at
      `__module_init()`.
- [ ] Each of the 112 reports a status attributable to a real cause (pass, or a
      named Atomics/agent gap), not to harness init.
- [ ] #4020 and #4170 are closed as done, with one of them noted as the duplicate.
- [ ] The chosen scope (1 vs 2 above) is recorded here before implementation.
