---
id: 7909
title: "Prepared path: Octane's shared base.js runs its module init (closure conditional arm, captured reassigned parameter, Date.now as a value)"
status: done
created: 2026-12-07
updated: 2026-12-07
completed: 2026-12-07
priority: high
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
horizon: s
assignee: ttraenkler/claude-octane
related: [874, 7905, 7354, 7350, 7686]
---

# #7909 — Octane's `base.js` on the Prepared path

## Problem

Measured with the Octane IR-only lane ([#7905](7905-octane-ir-only-lane.md)) on main `bf541eb6`, 2026-12-07: seven
of thirteen Octane benches trap during module init on the Prepared path before any benchmark code runs. All seven trap
in Octane's shared `base.js`, which every bench prepends. The function bodies that compiled to the run-time abort
there, identical in every bench (driver line numbers):

| line | function | refusal |
| --- | --- | --- |
| 32 | `performance.now = (function(){ return performance.now \|\| … \|\| Date.now; })()` | `Date.now is not reachable on this path yet (#7350 B3bc)` — the trap that fires first |
| 50 | `function Benchmark(…)` | `conditional arm has no carrier` (`this.Setup = setup ? setup : function() {}`) |
| 141 | `BenchmarkSuite.RunSuites` | `captures non-local binding "skipBenchmarks"` (a reassigned parameter a nested function reads) |
| 191, 201, 211 | `GeometricMean*` | `log += Math.log(x)`: the realm's `Math` is not modelled past `pow` once a program writes `Math.random` |

## Implementation Plan

Three independent gaps, each closed in the module that already owns its siblings. Out of scope: the `Math` row,
which is the open Math-object work (#7816, open PR 7874 "support ordinary properties on the standalone Math object").

1. **Closure arm of a conditional** (`src/ir/from-ast.ts` `lowerConditionalBranches`,
   `src/ir/conditional-carrier-join.ts`). The carrier join boxed each typed arm with `boxConcreteToDynamic`, which has
   no closure case. It now boxes with `carrierOperand` (`function-object-lowering.ts`), the front end's one boundary
   for a value stored on the carrier, which boxes a closure as its function value where closures are function objects
   and is `boxConcreteToDynamic` elsewhere. Reuse, no new boxer. `ConditionalArm.box` loses its now-unused type
   parameter. On the Prepared lane the same boundary also boxes a raw externref arm (#7354 O1c: the legalization
   proves its kind or refuses), which the join had refused; every other lane boxes exactly as before.
2. **Reassigned parameter a nested function shares** (`src/ir/function-hoisting.ts` `functionMutations`). On the
   Prepared lane a function body's entry already moves a captured parameter into a cell (`hoistFunctionBody` →
   `sharesCell` → `bindCapturedLocal`), but a reassigned parameter had been put in a slot first, which the capture
   walk refuses. `mutableParameter` now answers "no slot" for a parameter that `sharesCell` in a body the Prepared lane
   hoists (not a class constructor's `_init` body, which `hoistFunctionBody` skips), exactly as it already did for an
   `arguments`-mapped one. The lifted-closure lowering in `from-ast.ts` had its own copy of the "reassigned parameter
   → slot" test; it now asks the same `functionMutations` with the closure's own strictness, removing the duplicate.
   A lifted Annex B block function's mapped parameters are now decided as a top-level declaration's are.
3. **`Date.now` as a value** (realm catalog and the Date family). The catalog already lists `Date.now`; the realm did
   not hold it. A native program has no clock (`new Date()` and `Date()` already abort with "Date clock and call forms
   are unavailable"), so `Date.now` is held as a function value (`length` 0, `name` "now", one identity) whose call
   is the same run-time abort. Shape of `Date.UTC`, its sibling: id constant in `shared/contracts/date-now.ts`,
   `identityOnly` and the value-intrinsic list in `native-realm-catalog.ts` (its catalog implementation stays
   "unavailable", unlike `UTC`'s: there is no clock), the Date family `base` in
   `native-realm-requirements.ts`, `BUILTIN_RUNG_NAMES.dateNow`, and an identity rung whose algorithm is `dateNow`
   in `dynamic-date.ts`, which shares the clock message with the constructor.

Acceptance:

- `tests/issue-7909-octane-base-js-prepared.test.ts`: four Prepared programs agree with node (or abort where node
  reads the clock); all four fail on main.
- richards and deltablue run their module init and every benchmark's `Setup`/`run`/`TearDown` (with Octane's own
  result validation) on the Prepared path with an unmodified `base.js`.
- Code quality: no new boxer or mutability predicate; the duplicated reassigned-parameter test in the lifted-closure
  lowering is removed; `Date.now` follows `Date.UTC` file for file, except the native-member list (no algorithm).

## Result

- New tests: 5/5 pass; the first four fail on main (the direct `Date.now()` call, the fifth, compiled to a refusal
  there). A reassigned parameter a nested function shares in a class constructor also works now (refused on main).

Related suites: 49 Prepared/Date/realm test files (1,644 tests) on this branch; the 7 failures there fail
identically on main `be9fb8a2` (date-native `Date.now()`, #3518 realm catalog, two #4577, #7354 Ty, #7354 L0c dead
code, the string storage boundary). One changed verdict was intended: `tests/issue-7354-fa-function-values.test.ts`
expected "a nested closure reading a written parameter" to refuse; it is now an agreement test.
`pnpm run check:ir-fallbacks`: OK.

## Review

Adversarial review (fresh-context agent, diff and plan only), 2026-12-07. Findings and resolution:

- Lifted closures passed the enclosing function's strictness to `functionMutations`: fixed (closure's own).
- A class constructor's `_init` body is not hoisted, so "no slot" there would demote after claiming: fixed
  (`hoistedBody` excludes it); covered by the class case in the test.
- The conditional join now boxes an externref arm on the Prepared lane: intended, stated in the plan above.
- `Date.now` stays "unavailable" in `NATIVE_MEMBERS` unlike `Date.UTC`: intended (no clock), stated in the plan and
  in `date-now.ts`.
- `Date.now`'s constants lived in `date-utc.ts`: moved to their own `shared/contracts/date-now.ts`.
- Stale `functionMutations` header and unclear JSDoc: rewritten; `dateNow`'s comment now says why it aborts.
- Rebutted: `armOnCarrier`'s own dynamic check duplicates `storedCarrierValue`'s. It is the generic join's contract
  for any `box` callback (an arm already on the carrier is not boxed), not a property of this caller.
- JS-host `gc` output: unchanged (the reviewer traced both changed paths off the Prepared lane to the old code).
- Octane drivers from the #7905 lane, compiled through the Prepared entry with a statement appended that runs each
  benchmark once at the end of module init: richards and deltablue complete with Octane's validation. The remaining
  abort bodies are in functions the harness does not call (`RunSuites`' `window.setTimeout` read, the
  `GeometricMean*` Math reads).
- Not yet a score: on the Prepared path an exported function of a module that runs top-level code is exported as a
  global holding the function value, which the host cannot call, so the harness cannot call `octane_run`. Timing the
  module init with and without N runs gives richards ≈ 12,967 µs/run (node ≈ 86, legacy standalone ≈ 3,564) and
  deltablue ≈ 30,241 µs/run (node ≈ 71, legacy ≈ 9,968), single machine, 2026-12-07; an estimate, not a harness row.

Follow-ups (not filed here): host-callable exports from a module with top-level code; `Math` with a written
`Math.random` (#7816); a sloppy read of an undeclared global (`window.setTimeout`); the Prepared path's speed.
