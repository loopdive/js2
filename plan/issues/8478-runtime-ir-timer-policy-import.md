---
id: 8478
title: "arch: the timer callback bridge imports its exception policy from runtime/contracts, so runtime and ir are no two-way pair"
status: done
completed: 2026-12-22
sprint: Backlog
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: refactor
area: compiler
language_feature: compiler-internals
goal: compiler-architecture
parent: 6797
related: [6797, 6808]
requested_by: ttraenkler/claude-lead
---

# #8478 -- the timer callback bridge imports its exception policy from runtime/contracts

## Problem

`scripts/check-import-cycles.mjs` counts the edges between two directories that import each other. `src/runtime/` had
one value import from `src/ir/`: `standalone-timer-callback-bridge.ts` took `ASYNC_CALLBACK_EXCEPTION_POLICY` from
`ir/async-runtime-providers.ts`. That file only re-exports the constant (through `ir/runtime/async-providers.ts`); its
definition is in `runtime/contracts/async-provider-schema.ts`. Because of this one edge back, every import of a runtime
contract by the IR counted, and each PR that adds one needs a grant (measured for the RegExp PRs 8424 to 8465).

## Implementation Plan

- Import the constant from where it is defined, as `runtime/host-async-imports.ts` already does. No other change: it is
  the same object, and the module is part of the JavaScript adapter, not of the compiler's output.
- Quality criterion: no new module, no grant, no second definition.

## Result

`node scripts/check-import-cycles.mjs --json`, 2026-12-22, main f1df84e337 and this change on it:

| Number | Before | After |
| --- | --- | --- |
| `ir->runtime` | 20 | not two-way |
| `runtime->ir` | 1 | not two-way |
| two-way directory pairs | 10 | 9 |
| largest SCC / SCCs over one file | 693 / 4 | 693 / 4 |

Every other pair keeps its count. Scratch merges of main with PR 8424 (1f0cfcc04c) and PR 8465 (ed08c7b295) failed the
gate with 25 and 27 for `ir->runtime`; with this change both pass without a grant.
