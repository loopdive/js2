---
id: 8027
title: "Collect guarded entry sites once and verify constructor hits and misses"
status: in-progress
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7772, 7791, 7988, 8012, 8013]
assignee: "ttraenkler/codex"
---

# Collect guarded entry sites once and verify constructor hits and misses

## Evidence

The [independent review of guarded constructors](https://github.com/loopdive/js2/pull/7526#issuecomment-7754382473) found two problems. A dispatcher that always runs the general case passes the current constructor test. Also, the invocation planner scans for candidate closures and call sites and then the backend walks every lifted function looking for those same sites. At `9dc4b3a2ccee6` the lifter passes both instruction objects through unchanged. It rewrites nested arrays and supplies invocation operands around the call. A full lift keeps the same adapter expressions that the planner visits. A partial lift cannot specialize calls.

## Implementation Plan

1. In `src/backend/wasmgc/program/guarded-prototype-methods.ts`, reuse the single association of allocation instructions, ambiguous identities and call instructions for both constructors and methods. Have `src/backend/wasmgc/program/invocation-context-plan.ts` build it in its existing instruction walk. Pass it through `src/backend/wasmgc/program/invocation-context.ts` only after a fully private lift. Remove the two duplicated presence tests and the second whole-module discovery walk. Keep the final ABI checks, tag, dispatch, type identity checks and replacement walk.
2. In `tests/issue-8013-prepared-construct-bindings.test.ts` use the shared Prepared options and the existing diagnostic Wasm counter helper. Verify actual wrapper and dispatcher entry counts with the original callee, a replacement and a restored callee. Match JS results for each. A permanently missing guard and a permanently successful guard must both fail the test. No production counters.
3. Compare emitted bytes against the current main compiler on unchanged Acorn, invocation fixtures and JS-host samples. Exercise the invocation, method, closure origin and constructor suites. A byte-identical result is a compiler simplification, with no claim of faster parsing. Code quality requires one owner of guard eligibility, one discovery walk, no duplicate test setup and no added runtime state.

## Coordination and follow-up

The existing [source binding specialization](https://github.com/loopdive/js2/pull/8096) removed 41,131 of 41,132 dispatcher entries at a cost of 1,078 O4 bytes. Its −0.51% warm timing was inside control variation. This is enabling work for typed constructor entries in [direct calls and typed function entries](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7988-prepared-direct-calls-typed-entries). The next comparison must retain compact allocations and test a typed call boundary. The original implementation reused the guard ABI instead of introducing a second dispatcher.

The source binding hint and the single-write allocation proof in `compact-record-sites.ts` have different obligations. A prediction can tolerate rebinding because it is checked on the actual closure. A storage decision cannot discard ambiguity. Consolidating the binding evidence requires preserving the original per-site association through legalization. Coordinate that interface, the remaining method-specific names and the treatment of absent `observesNewTarget` with Session C during the [legalization split](https://github.com/loopdive/js2/pull/7526#issuecomment-7754405486).
