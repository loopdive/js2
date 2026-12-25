---
id: 9146
title: "test262: `Atomics.waitAsync` inside `$262.agent` agents on the Prepared path"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-24
updated: 2026-12-25
priority: medium
horizon: m
feasibility: hard
reasoning_effort: max
task_type: feature
area: test-runner
language_feature: test262-harness, atomics
goal: test-infrastructure
related: [4365, 8846]
origin: "Split from #4365 on 2026-12-24: the agents of #4365 run every text except those that call `Atomics.waitAsync`."
---

# #9146 — `Atomics.waitAsync` inside `$262.agent` agents

## Problem

[#4365](4365-test262-262-agent-missing-atomics.md) runs Test262's agents (`$262.agent`) on the Prepared path as
generators over the realm's waiter list. An agent text that calls `Atomics.waitAsync` gets no program
(`tests/test262-agent-programs.ts`, `atomicsMember`), so its `$262.agent.start` throws
`TypeError: $262.agent.start: no agent program was compiled for this text`.

Measured with `scripts/ir-census/prepared-census.mts --harness real` on the #4365 branch, 2026-12-24: 50 of the 109
files that call `$262.agent.start` still fail, all for this reason. They are ES2024 files under
`built-ins/Atomics/waitAsync/`.

## Why it is not a small change

A `waitAsync` in an agent settles a promise, and the reactions of that promise are jobs of the agent. The agent must
run its own jobs, at its own scheduler points, not the main program's job queue. The main program's jobs run only at
the end of its initializer (`drainAgentJobs`). So the scheduler (`tests/test262-agent-runtime.js`, `turn`) needs a job
queue per agent, or a way to run the realm's jobs that belong to one agent.

## Implementation Plan

Every agent text of the corpus uses `waitAsync` in one of three ways, so no agent needs a job queue:

- `await Atomics.waitAsync(…).value` directly in an `async` broadcast callback, or in an async function that the text
  ends by calling (`(async () => { … })();`);
- `Atomics.waitAsync(…)` whose result is read without an `await`, or that throws.

What such an `await` waits for is a string or a waiter's promise, which only a notify or its timeout fulfils. The
generator that runs the agent can therefore poll it, as it polls `Atomics.wait` since #4365.

- `tests/test262-agent-programs.ts`: the callback may be an arrow or async function (`isAgentFunction`,
  `generatorEdits`); the last async call of a text becomes `yield*` of a generator (`lastCallee`); `awaitEdits` writes
  the poll. An `await` of anything else, `for await`, and an async call that is not the last statement still get no
  program, because they could need a job.
- `tests/test262-agent-runtime.js`: one poll, `outcome(value)`, for `Atomics.wait` and the `await`.
- `src/` does not change.

Acceptance: the 50 files pass; the unit tests compare files with node on real worker threads, and a changed file that
must fail fails on both; the refused forms are pinned; no second waiter list, clock or job loop.

## Result

Measured 2026-12-25 on main 28c6ba0ef8 with this change, IR path, standalone:

- All 50 files under `built-ins/Atomics/waitAsync` that start agents pass (before: 0).
- 75 of the 77 files of `built-ins/Atomics/notify` and of `wait/bigint` and `notify/bigint` pass, as before. The other
  two are `wait/bigint/cannot-suspend-throws.js` (an agent that may not block) and
  `notify/immutable-buffer-returns-0.js` (a proposal).
