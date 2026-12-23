---
id: 8080
title: "Keep guarded predicate results unboxed across conditional joins"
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
related: [8048, 8078, 7981]
assignee: "ttraenkler/codex"
---

# Keep guarded predicate results unboxed across conditional joins

## Evidence

On 16 December, the compiler on main at `8eec3771da02d` produced the same Acorn module as the merged receiver argument branch. A separate instrumented copy of that O4 module counted 63,476 calls to one small predicate in the subscript parser. Of these, 46,385 still went through a value-returning wrapper even though a private boolean entry existed. Two more sites accounting for 29,294 calls only need truthiness. A third has 17,091 calls whose result can be written to user-visible properties and must remain a JS value when the method is replaced.

The experiment on the same inputs reduced general truthiness checks in the caller from 70,314 to 41,020. The full parse still makes the same 106,410 calls to that predicate. It also exposed a profiling gap when a copied method contained a remaining generic read. The regular implementation must keep all executed copies visible to training.

## Implementation Plan

1. In `src/backend/wasmgc/program/predicate-flow.ts` analyze all uses of private locals before `guarded-prototype-methods.ts` selects its existing guarded entries. Transfer boolean demand across a conditional only when control cannot carry a different representation to its exit. Keep every producer in place. Let the existing checked miss convert the actual dispatcher return, including arbitrary user values. Reject mixed value uses, parameter retyping, and uncertain control flow.
2. In `fused-property-numbers.ts` reuse the existing guarded object comparison for a property on the left and a parameter on the right. Fall back to existing strict equality for nonobjects. In `receiver-arguments.ts` reuse the checked wrapper and local remapping to inline small straight-line bit results. Keep the closure cast, original dispatcher and public entry. Propagate both moved and copied profile owners in `fused-property-read.ts`.
3. Reuse the physical instruction graph walkers. Keep method eligibility, demand propagation and local remapping separate. No extra per-instance fields or checks based on application names. Preserve ordinary and profiled output fingerprints and cover misses without reevaluating operands.
4. Exercise both structural proof boundaries and real executions in the prepared predicate and receiver tests. Check ASTs, public API, token streams, fallback on mutation and throw, selected test262 verdicts and byte-identical JS-host controls. Compare the full warm parse with a duplicate control, native V8 and direct Wasm. Separate compiler, optimizer, harness, load, init and first-parse costs. Check memory and module size independently.

## Result

The prepared WasmGC backend now retains an unboxed predicate through private local assignments and fallthrough joins. It examines all physical arms before rewriting and propagates transfer hazards to parents once. A shared arm can still produce a JavaScript value elsewhere. A replaced method runs through the original dispatcher with the already evaluated arguments. The truth test observes its actual result. A value that escapes still uses the ordinary entry.

Small checked hits reuse the existing receiver view and leave the closure cast in place. The inliner charges each emitted occurrence against an 80-instruction bound, including shared arms, and rejects parameter writes, loops, handlers and branches. Training follows the relocated entry and every inlined read. A property compared with an argument uses the existing checked identity helper with the original strict comparison for primitive values.

## Measurements

On 16 December 2026, Node 25.9.0 on ARM64 parsed unchanged Acorn 8.16.0 with itself in ECMAScript 2025 module mode. The 230,975 source bytes have SHA-256 `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`. Each series rotated eight process groups in both orders. Each variant ran 20 warmups and 15 blocks of two full parses per group. Paired percentages compare each block with the mean of two separately started copies of the reference. The reference compiler was main `8eec3771da02d`, including the change for plan 8078.

| Series | Reference | Predicates | Direct Wasm | Native V8 | Paired time change | Faster groups |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 109 | 24.69 ms | 24.17 ms | 71.15 ms | 4.03 ms | −1.56% | 8/8 |
| 113 | 24.38 ms | 23.77 ms | 70.83 ms | 4.45 ms | −2.38% | 7/8 |

The unoptimized module grew from 2,995,745 to 2,996,687 bytes. Binaryen O4 produced 2,883,843 and 2,883,832 bytes, respectively. As for the reference, the unsupported flatten pass for standardized try_table was omitted. The rebuilt candidate matched both measurements byte for byte, with O4 SHA-256 `7975eac1ed78cedeeb090734d7248ae059ab2e80de3701b3a34e2ed9168ee057`. A separate instrumented copy counted 575,406 general truth checks instead of 623,236 and 183,212 generic strict comparisons instead of 292,186. The experiment with a wider struct, constructor wrappers and field stores is separate from this change.

## Verification

- All 189 focused tests across eight files passed, including the compiler boundary suite. The final parameter test distinguishes the copied identity comparison from the existing two-property case. TS7 passed. Deep shared arms and branches have explicit traversal regressions.
- A training run on an inlined property read observed 127 hits in 129 visits. The first lookup had a cold slot hint. The final lookup observed a newly installed getter. The plain, training and replay builds agreed with V8, including after method replacement, and the profile fingerprint matched the plain module.
- All 23 ASTs and both public API checks matched before and after O4. The standalone build had no host imports or aborted bodies. In a separate receiver and method mutation probe, 42 regular cases matched V8. The two existing prototype replacement traps for `Object.setPrototypeOf` and `__proto__` were unchanged.
- The 320-file standalone test262 comparison on the measured base showed identical file outcomes, compiler paths, errors and abort information. Each run had 102 passes, 42 runtime failures and 176 compile errors. Both commands exited 1 because of these existing failures. All 26 JS-environment controls matched. This is a filtered comparison, not a full edition score.
