---
id: 8362
title: "Reuse guarded method targets across a Prepared receiver region"
status: done
completed: 2026-12-23
sprint: current
created: 2026-12-21
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7682, 8351]
assignee: "ttraenkler/codex"
---

## Evidence

On 2026-12-21, the local integration of #8393 at a04138587d0e with ff5b260c1890 produced O4 module 85f7d7d0fd692587399d8c90b6335faa42df39f168e7d17dc2beb67ce61e9971 before branch hints. Full warm runtime-input parse 8.864 ms vs native JS 4.294 ms and direct 77.361 ms in six rotated groups. Separate instrumented copies counted adjacent view-cell and value loads, changes in non-null identity and writes to the most recently seen cell for each field. These are profile observations only.

Select fields using esbuild and Axios alone. Require at least 1,000 non-null loads in each, at most eight cell changes, zero observed writes to value or flags, and a single non-null closure identity across both parses of each input. A fresh instance is used for each workload. Forty fields qualify. The held-out self-parse had 733,513 non-null function hits, 37 null probes, and no observed change of non-null identity on the second parse. Eight batches cover the entire receiver view. Four frequently probed slots never supplied a payload and must not qualify. Only 41,842 of 1,267,199 direct local view loads inside the hottest scanner were repeats without an intervening call, local replacement or view write.

## Implementation plan

1. Reuse receiver-view ownership and the existing call-target guards. Authenticate a group of live data descriptors and exact callable identities once, without executing getters. Profiles may choose candidates but may never establish correctness. Do not retain parser instances in module globals.
2. Invalidate on a changed payload, descriptor, shadow, owner, prototype link or layout. Use a shared validity check only where all writer paths are covered. Keep the original calls if writer coverage is incomplete. A missed probe resumes at the first outstanding Get or Call, preserving evaluated arguments and effects.
3. Start with groups in the native cursor dispatch, then use measured hot guarded edges in ordinary callers. Keep the proof independent of program names, source offsets and fixture-specific slot indices.

## Acceptance

Reuse the existing receiver and writer analysis in the WasmGC backend. Avoid a second object representation or a second call planner. Compare dynamic checks, writes, memory, code size and whole warm parse with matched controls. Test same-target getters, shadowing, prototype replacement, deletion and redefinition, callbacks and restoration. Verify the full AST, token, API, input-switch and mutation suites, affected test262 verdicts and byte-identical JS environment output. Report compiler, optimizer, load, init, harness, cold and warm times separately.

## First implementation

A checked dispatch prefix now lends its receiver and immediate parent proof to later method probes in the same audited region. Each use still checks its own shadow slot and the live typed callable. The cold prefix never publishes a proof. A failed later probe enters the existing outline at that operation. Do not cache callables across unrelated calls or add a realm-wide write barrier. Keep the closure scratch restoration if any continuation can observe it, including a different parent of a shared arm or a back edge.

On the pinned runtime-input parse against a04138587d0e, instrumented O4 counted 56,214 fewer descriptor-flag reads and 56,212 fewer conditional operations. The initial prototype added 41,891 function-field reads. The continuation check reduced that increase to two. The final hinted module shrank from 2,190,811 to 2,190,367 bytes. These counts do not establish a speedup.

Nine focused tests passed, including forced prefix rejection, getters, preservation of a skipped call, mutation and shared control flow. Both the original and optimized standalone module matched 23 ASTs, 41,890 tokens, two API cases and three changes of input. Broader ordinary callers remain outside this change. Require a separate proof of writer coverage before extending the optimization.

Covered by `tests/issue-8102-prepared-method-regions.test.ts`. Landed with the combined Acorn stack of #7682.
