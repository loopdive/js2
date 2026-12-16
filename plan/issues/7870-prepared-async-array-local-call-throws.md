---
id: 7870
title: "Prepared compile throws instead of refusing when a called async function has an array local"
status: ready
sprint: Backlog
created: 2026-12-06
updated: 2026-12-06
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: bug
area: ir
language_feature: async-functions
goal: ir-full-coverage
assignee: "ttraenkler/L7704"
related: [7858, 3527]
---

# Prepared compile throws instead of refusing when a called async function has an array local

Found while measuring [#7858](./7858-ir-native-frames-standalone-prepared.md).

## Problem

On the Prepared whole-program path, a standalone compile throws a `PreparedIrProgramInvariantError` instead of
returning a refusal. RV's run reports the subclass `PreparedValidatorError` (`src/ir/program/prepared-validator.ts`).
It throws only in the default abort-body mode. A throw is a defect: the Prepared path must refuse what it cannot build (CLAUDE.md, "refuse at select,
never claim a unit and then withdraw it").

Probe on main `e4855be1`, 2026-12-06, through `compile` from `src/test262/test262-prepared-entry.ts` with
`target: "standalone"` and `wholeProgram: { kind: "prepared-program-required", version: 1 }`, in the default
`unlowerableBodies: "abort"` mode (the fourth parameter of `compile`, a test seam):

| Case | Source | Result |
|---|---|---|
| arrAwait | `async function f(): Promise<number> { const a = [1, 2]; await 0; return a[1]; }` + `export function run(): number { f(); return 1; }` | **throws** |
| arrNoAwait | the same without `await 0` | **throws** |
| exported | `export async function f() …` (same body) + `run` | **throws** |
| numAwait | `const a = 2` instead of the array | refuses (8 gaps: native async frame, native Promise inventory) |
| noCall | arrAwait without the call in `run` | refuses (`source declaration and prepared callable slots disagree`, …) |

With `unlowerableBodies: "refuse"`, arrAwait, arrNoAwait and noCall return the refusal `a dynamic value flows into
number | PromiseLike<number> without a conversion (ReturnStatement)`, so `f`'s body is the unit that cannot be
lowered. In abort mode it gets an abort body.

The thrown message: `body <unit of run>: call f resultType externref contradicts the module-declared result f64`.
The array is the trigger, not the `await`. The caller `run` lowers its call to `f` with result type `externref`. The
module declares `f`'s result as `f64` (`Promise<number>` unwrapped). The body check raises an invariant instead of a
located failure.

## Implementation Plan

To be written when picked up. First steps:
- Abort mode is the trigger: compare the abort body's declared result for an async owner with the result type the
  caller's call is lowered with.
- Find where the call's `resultType` is chosen for an async callee: from-ast call lowering versus the Prepared callable
  ABI for `funcKind: "async"`.
- Find why the array local changes the callee's declared result: the f64 path is taken only when the body has an
  array.
- The fix makes the two agree, or makes the disagreement a located refusal at the earliest stage that can see it.
  Do not catch the invariant.

Acceptance:
- The three throwing cases return a failure, not a throw.
- A regression test pins them.
- `check:prepared-bytes` is identical.
