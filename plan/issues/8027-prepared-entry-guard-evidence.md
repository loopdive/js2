---
id: 8027
title: "Collect guarded entry sites once and verify constructor hits and misses"
status: done
completed: 2026-12-16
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

## Result on 16 December 2026

The invocation planner collects actual call and allocation instructions with the context demand walk. It deduplicates visits to the same instruction and permanently invalidates a hint on the second distinct allocation. The emitter consumes these sites after the full lift and type checks. There is no second discovery walk and no second candidate-presence predicate. No change to source-level hints, the runtime tag, emitted wrapper names or ABI.

The constructor test reuses `preparedOptions()` and `counter()`. It checks the uninstrumented binary first, then adds two counters to a private copy. In order, the fixture exercises the original closure, a replacement, the original again, and a replacement during argument evaluation after the original callee was saved. Wrapper deltas were 1, 1, 1, 1 and two-argument dispatcher deltas were 0, 1, 0, 0. Every return value matched native JS.

- Four Prepared suites passed 21/21, including the invocation ABI, prototype method, closure origin and constructor fixtures. Typecheck, lint and the compiler inventory passed on the development base.
- Four independent standalone modules covering 23 invocation cases were byte-identical with and without the change on `9dc4b3a2ccee6`. Each case also matched native JS on fresh instances. Fifteen JS-environment binaries matched byte-for-byte, with 11 unchanged refusals.
- The full unchanged Acorn 8.16.0 standalone Prepared module on that base stayed byte-identical at 3,004,765 bytes, SHA-256 `c240b31a7bc7df67b2024ed1c51fa026aa573b2a974b455257fd1d011d41e20c`. With the [guarded field tests](https://js2wasm.loopdive.com/dashboard/issue.html?slug=8026-prepared-guarded-field-tests) at `1cd192e362792`, the before and after modules were again identical at 3,006,082 bytes, SHA-256 `2f84b17fc9910f4e9ca516cf8b37d20cd995a8cae9fcaa1e204d02e57766a8ff`. All 23 ASTs and both public API cases passed in each build. No new parse speed is attributed to identical binaries.
- Independent review found no blocking correctness or quality issues. It checked the shared instruction graph, the retained adapter expression, consumer resets, partial lifts, ambiguous allocations, exported wrappers and type checks.
