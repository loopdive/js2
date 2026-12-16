---
id: 8049
title: "Prepared: a typed local, result or consumer that receives the dynamic value widens instead of aborting"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: m
feasibility: hard
reasoning_effort: max
task_type: bug
area: compiler
sprint: current
goal: ir-full-coverage
parent: 8046
related: [7687, 7354, 7375, 7144]
---

# Widen, do not abort, when the dynamic value reaches a typed slot

## Problem (measured)

On the Prepared path, ordinary ECMAScript accumulator loops abort the whole function at run time. Example:

```js
export function run() {
  var sum = 0;
  for (var i = 0; i < arr.length; i++) sum += arr[i];
  return sum;
}
```

The pieces involved:

- `sum` is typed f64 from its initializer.
- `arr[i]` lowers to the dynamic carrier.
- The store is refused: `ir/from-ast: assignment to "sum" (f64) got dynamic`, or for `+=`
  `compound assign RHS has no numeric carrier (got dynamic)`.
- The function becomes an abort body, which reaches `unreachable` when called.

Measured 2026-12-16 on main `90928f3`, `benchmarks/suites` as type-stripped JS (see #8046):

- **16 of the 21 failing benchmarks** refuse first here:
  - 11 on a dynamic store into an f64 local (`sum`, `count`, `total`, a captured `sum`);
  - 5 on `a dynamic value flows into number without a conversion (ReturnStatement)`.
- The Acorn npm-compat driver needed `checksum += Number(parse(...).body.length)` for the same reason.

`ToNumber` at the store would be wrong for `=` and `+=`: `+` concatenates when either operand becomes a string, so
`sum` must be able to hold the dynamic value. Only the ToNumeric compounds (`-=`, `*=`, …) store a number.

## Why it is a chain

#7687 (`src/ir/source-dynamic-locals.ts`, `src/ir/source-dynamic-provenance.ts`) widens a local only when a store
is *evidently* dynamic. The rule is fail-closed: an element or member read out of a value the checker types is "no
evidence". So `sum += arr[i]` keeps `sum` typed, and from-ast refuses the store.

An experiment, not committed, made the locals' store question `may-carry` instead of `evident`
(`(write) => storeCarries(write, "may-carry")` in `sourceDynamicProvenance`). Same corpus:

1. The local refusals disappear.
2. 9 of the 11 benchmarks that compiled before the crash below now refuse one layer later. `run`'s result is
   typed number (the propagated unannotated result), and the widened `sum` flows into it:
   `a dynamic value flows into number without a conversion (ReturnStatement)`.
3. A compiler invariant fires on `mixed/fibonacci`, which **passed before the experiment**:
   `PreparedIrProgramInvariantError … i32.trunc_sat_f64_s operand must be f64, got externref`
   (`src/ir/program-middleend-ir.ts:67`). A consumer still assumes f64 for a now-widened value.

So the widening must cover all three: locals, unannotated function results, and every consumer that reads a widened
value as f64. Widening locals alone regresses programs that pass today.

## Implementation Plan (to be completed by the owning lane)

Target structure: no second mechanism.

- **Locals.** Extend #7687's fixpoint (`sourceDynamicLocals`).
  - A store that *may carry* the dynamic value widens for `=` and `+=`.
  - The ToNumeric compounds keep their `numeric` write kind and never widen.
  - Decide whether "may carry" applies to every member/element read, or only to reads whose lowered value can be
    the carrier. Measure both before choosing.
- **Results.** The unannotated-result contract (`resultIsDynamic` / `propagatedResult`) answers dynamic when a
  returned value is a widened local. Its existing `carries` query should already reach this once the local is
  widened; verify that.
- **Consumers.** Find the consumer behind the `i32.trunc_sat_f64_s` invariant and make it read the widened value
  through the dynamic path (ToNumber where the operation is numeric), not as f64.
- **Exported numeric entries** (`export function run(): number` in a TS entry) keep their primitive signature.
  Their return converts with ToNumber at the boundary, as the presentation's primitive signature requires.

Measure before merging:

- the 24 JS-form suite benchmarks: pass count, and no benchmark that passes on main regresses;
- the Acorn driver without the `Number(...)` workaround;
- the test262 IR path for the current edition (the merge-queue gate) and the whole corpus;
- `check:prepared-bytes`, to see how many typed locals turn dynamic in existing programs. That is the performance
  cost of the change, and it must be stated in the PR.

Acceptance:

- No abort body for the 16 benchmarks above on this cause.
- `mixed/fibonacci` still passes.
- No test262 regression in a completed edition.
- One widening rule, no special case per benchmark.
- An adversarial review recorded in the PR.
