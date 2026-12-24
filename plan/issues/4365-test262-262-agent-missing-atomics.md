---
id: 4365
title: "test262: `$262.agent` on the Prepared path — agents as generators over the realm's waiters"
status: done
completed: 2026-12-24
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
related: [1523, 1354, 3405, 4020, 4170, 8846, 8938, 8920, 9146]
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
| Harness order and parts | `tests/test262-original-harness.ts` `harnessSourceParts(meta, async, body)` | the existing part list | Only for a body that uses `$262.agent` (`/\$262\.agent\b/`, 112 files of the corpus, all under `built-ins/Atomics`): shim, agent runtime and the body's agent programs come before the includes. This holds in **every** lane that assembles the harness (original, native and linked), not only where the agent probe succeeds; the linked lane also gets one harness provider per agent test, as `prewarm-test262-harness-providers.mjs` keys providers by prefix text. Every other test's assembly is byte-equal to main's. The JS-host (`gc`) verdicts of the 112 are believed fail→fail (all fail in the local `test262-current.jsonl` of 2026-05-21); not re-measured. |
| Agent texts as programs | `tests/test262-agent-programs.ts` (new, runner side, outside `src/ir/eval/`) | TypeScript's parser | Each `$262.agent.start(T)` is a pattern: the literal parts of T around its substitutions. Each substitution becomes a parameter `__js2wasm_hole_k`, admitted only where a numeric literal reads as the same value. The broadcast callback becomes `function*`; every `Atomics.*` call yields first; `Atomics.wait`/`$262.agent.sleep` become `yield*` polls. A read of a binding the text does not declare and no fresh realm has throws a ReferenceError; its `typeof`, a write of it, or `globalThis` is refused (see "Host deviations"). A text this cannot write is left out, and its `start` throws a named TypeError. |
| Scheduler | `tests/test262-agent-runtime.js` (new, plain JS) | the `evalScript` ReferenceError probe | Matches the run-time text against the patterns (hole = canonical non-negative Number, or a BigInt literal with `n`, which a string substitution gives: `wait/bigint/value-not-equal.js`), runs agents round-robin at `broadcast`, `getReport`, `sleep` and every main-side Atomics function on an element. What an agent throws ends that agent only and is named by the hang guard; it never reaches the main program. Without the private entries `$262.agent` stays absent. `scripts/test262-fyi-runtime.js` is untouched. |
| Waits and clock | `src/ir/program/dynamic-agent-waiters.ts` | the #8846 waiter list, `passTime`, `expireEarliest`, `agentHead`, `settleWaiters` | An agent's `Atomics.wait` is `Atomics.waitAsync` plus polls of `__js2wasm_agent_woken(promise)`, so `notify` counts and wakes agent waiters in FIFO order through the same list. `__js2wasm_agent_clock(ms)` clamps `ms` (NaN or negative: 0, `nonNegative`), lets it pass with `passTime`, then times out the waiters up to the new time; `expireEarliest` gains an optional bound, and its loop is one helper, `expireInOrder`, shared with `drainAgentJobs`. `__js2wasm_agent_scheduler(fn)` stores the scheduler in the head's new third element. |
| Main-side preemption | `src/ir/program/dynamic-atomics.ts` `elementArguments` | `letAgentsRun`, `paddedArguments` | The one argument step of the functions on an element (`onElement`, `doWait`) first calls the stored scheduler; not `pause` or `isLockFree`. Only in a program that names `__js2wasm_agent_scheduler` (`ProgramObjects.schedulesAgents`, `source-plain-objects.ts`) and may hold waiters, so every other program is byte-identical to main. |
| Entry recognition | `src/ir/functions/private-entries.ts` (#8987's table of js2's private functions) | the detach entry's lowering | The three agent entries are rows of the same table with one parameterised lowering, `agentEntry(name)`; the argument handling it shares with the detach entry is one helper, `firstOperand`. Their names are one contract, `src/shared/contracts/test262-agent-entries.ts`, which the table, the legalization and the source survey read. |

**Time.** `monotonicNow` reads `__js2wasm_agent_clock(1)`: each read takes a millisecond. The three files that use
`$262.agent` without `start` poll `monotonicNow` from `setTimeout(…, 0)` jobs while `Atomics.waitAsync` waiters time
out. On a clock that stands still they never end (measured: 3 census timeouts before this rule).

**Not in this issue:** `Atomics.waitAsync` inside agents (the 50 ES2024 files; their jobs would have to run at
scheduler points): split out as [#9146](9146-test262-agent-wait-async.md).

**Host deviations.** A real host runs each agent in its own realm, with its own global object and scope. Here every
agent is a generator in the main program's realm *and scope*: a free identifier of an agent text would read the main
program's binding (`var secret` in the main program, `typeof secret` in the agent: `"number"` here, `"undefined"` on
Node), and a write to `globalThis` would reach the main program. So a read of a name the text does not declare and that no fresh realm's global object has (`Object.getOwnPropertyNames` of a new `vm` context) throws the agent's
ReferenceError (`__js2wasm_agent.unbound`), as it would in a real agent: `wait/symbol-for-index-throws-agent.js` names
`Test262Error` in code it never runs. A text that asks such a name's `typeof`, writes it, or names `globalThis` is
refused (`identifierEdits`, `knownNames`, `readsBinding`). Constructors stay shared: none of the 109 files compares them across
agents.

**Merge order with PR 8957** (#8920, Prepared programs as WASI commands, draft). 8957 deletes `setNow` and gives time to
the host (`AGENT_NOW`, `AGENT_WAIT`, its `waitUntil`). `agentClock` here does not call `setNow`: it lets time pass with
`passTime` and reads it with `readNow`, the two functions 8957 rewrites, so it follows 8957's clock as it stands. Whichever
lands second keeps the other's `passTime`/`readNow`/`expireEarliest` bodies and this branch's `until` bound and
`expireInOrder`; no other rewrite is needed. Agreed on #8775.

**Acceptance.**
- Correctness: on the 109 files, every file that passes agrees with Node running real worker-thread agents
  (`tests/issue-4365-262-agent.test.ts`), and changed programs fail where Node fails.
- 0 ES5 pass→not-pass on the 1,200-file sample; byte identity of the 805 `prepared-byte-identity` programs.
- Code quality: no duplicated entry lowering (rows of the one private-entry table), no second waiter list or clock, and the
  shared prelude unchanged. No file over its size budget.

## Result (2026-12-24, `prepared-census.mts --harness real`; base main `4e248a190f`, branch merged with it)

| Set | Base | Branch |
|---|---:|---:|
| 109 files that call `$262.agent.start` | 0 | 59 |
| of them ES2017 (`/home/user/lanes/es2017/es2017.txt`) | 0 / 42 | 42 / 42 |
| 51 other Atomics files (`waitAsync` or `atomicsHelper.js`) | 48 | 51 |
| ES5 sample, 1,200 files (`/home/user/lanes/s5.txt`), base run on `4e248a190f` | 1,107 | 1,107 (0 pass→not-pass) |

- The 50 agent files that still fail are exactly those whose agents call `Atomics.waitAsync` (ES2024): their texts
  are left out, so `$262.agent.start` throws `TypeError: $262.agent.start: no agent program was compiled for this
  text`. They move to [#9146](9146-test262-agent-wait-async.md).
- Byte identity: `prepared-byte-identity.mts`, 805 of 805 programs identical to main. Of the 51 other Atomics files,
  48 compile to the same bytes as on main (sha-256 of the binary); the 3 that change are the ones that use
  `$262.agent` without `start` and now get the agent runtime (fail → pass). A `waitAsync` program without agents is
  byte-identical (`returns-result-object-value-is-promise-resolves-to-ok.js`, 247,840 bytes on both): the head's
  scheduler element and the scheduler check exist only where the program names `__js2wasm_agent_scheduler`.
- Node agreement: `tests/issue-4365-262-agent.test.ts` pins four corpus files against Node with worker-thread agents
  (two of them also changed so that they must fail), plus a synthetic file whose agent throws: Node fails it, and so
  does the Prepared path, because the agent's error no longer reaches the main program's `assert.throws`.

## Adversarial review (2026-12-24, fresh context, verdict FIX-FIRST) and resolutions

| # | Finding | Resolution |
|---|---|---|
| 1 | An agent's error is rethrown into the main program (false pass) | Fixed: `step` ends that agent and records the error, which the hang guard names; pinned by the agent-throws test. |
| 2 | PR 8957 deletes `setNow`, which `agentClock` called | Fixed: `agentClock` uses `passTime` and `readNow` only; `git merge-tree` with 8957 is clean in `dynamic-agent-waiters.ts`. Order agreed on #8775. |
| 3 | Agents see the main program's bindings | Documented above ("Host deviations"); a read of an unknown name throws the agent's ReferenceError, `typeof`/writes/`globalThis` are refused. |
| 4 | `agentClock` has no clamp | Fixed: `nonNegative` (NaN and negatives are 0); pinned by a test. |
| 5 | Wrapper over all Atomics functions with an `as` cast | Fixed: `elementArguments`, the one argument step of the functions on an element; no cast; not `pause`/`isLockFree`. |
| 6 | `agentClock` repeats `passTime`; two copies of the expire loop | Fixed: `agentClock` is built on `passTime`; one `expireInOrder` loop for it and `drainAgentJobs`. |
| 7 | +216 B in every `waitAsync` program | Fixed: gated on `ProgramObjects.schedulesAgents`; such programs are byte-identical. |
| 8 | Unreachable BigInt branch in `literal()` | Rebutted: `wait/bigint/value-not-equal.js` substitutes the string `"42n"`; dropping the branch lost that pass. Comment says so. |
| 9 | Plan text on assembly lanes was wrong | Fixed in the plan table (every lane, one linked provider per agent test). |
| 10 | `private-entries.ts` imports the lowering table for names | Fixed: names are one contract, `src/shared/contracts/test262-agent-entries.ts`. |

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
