---
id: 9146
title: "test262: `Atomics.waitAsync` inside `$262.agent` agents on the Prepared path"
status: ready
sprint: current
created: 2026-12-24
updated: 2026-12-24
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

To be written before code, with a fresh measurement on main. It must name:

- which module owns the agent's jobs (the runtime, or `src/ir/program/dynamic-agent-waiters.ts` next to the waiter
  list), and that it reuses `drainJobs` instead of a second job loop;
- the order of an agent's jobs against the main program's (the main program's run only after its initializer);
- acceptance: the 50 files measured, every pass agreeing with Node (`tests/helpers/test262-node-agents.cjs`), no
  pass→not-pass in the ES5 sample, the 805 `prepared-byte-identity` programs unchanged, and no file over its size
  budget.
