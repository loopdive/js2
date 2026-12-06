---
id: 7838
title: "Prepared whole-program path: classes as values (class unit body producers, class home and carrier value)"
status: in-progress
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: hard
reasoning_effort: max
horizon: m
sprint: current
goal: ir-full-coverage
parent: 7684
assignee: ttraenkler/L7711
related: [7829, 7833, 7243, 7055, 3522]
---

# Prepared whole-program path: classes as values

## Problem (measured)

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, front door
`wholeProgram: { kind: "prepared-program-required" }`), a class is not a value. Three probes on main `cbeeaf7c`,
all standalone:

- `class C { m() { return 1; } } var x = C;` → "whole-program source producer has no body producer for
  class-instance-method".
- `class C {} C.name` → `identifier "C" is not in scope in <module-init>`.
- `class C {} export { C };` → "export C has no local binding the Prepared path plans".

**Root cause.** `prepareSourceFunctionSignatures` (`src/ir/program-source.ts:1376-1380`) accepts only a
`FunctionDeclaration` unit with a body. Every other terminal unit kind refuses with
`whole-program source producer has no body producer for ${unit.kind}`. A class's constructor, methods and accessors
therefore never get a body, and the class never gets a binding or a value.

### Census

Source: the nightly full-corpus IR standalone measurement, run 47597937260, head `aabc9132`, test262 `b363f29d`,
2026-12-06 02:39 UTC. It has 48,735 rows: 11,962 pass and 31,261 compile_error. Each row is bucketed by the first
refusal in its `error`. Current main `cbeeaf7c` is two merges later (#7892, #7894), and neither touches class units.

| First refusal | Tests |
|---|---|
| no body producer for `class-instance-method` | 1,707 |
| no body producer for `class-static-method` | 1,408 |
| no body producer for `class-instance-getter` | 679 |
| no body producer for `class-static-getter` | 560 |
| no body producer for `class-instance-setter` | 84 |
| no body producer for `class-implicit-constructor` | 49 |
| no body producer for `class-constructor` | 36 |
| no body producer for `class-static-setter` | 15 |
| **subtotal: method-kind body producers** | **4,538** |
| class name not in scope (an identifier the test declares as `class X`) | 5 |
| "class C is exported, and the Prepared path has no class value to export" | 7 |
| anonymous class: "no stable IR class identity" | 4 |
| **total of the three families** | **4,554** |

- All 4,538 rows have `class` in the test body itself; none comes from a harness include.
- By directory: `language/statements/class` 3,009, `language/expressions/class` 1,228, then a long tail
  (compound and logical assignment, `Set.prototype`, `for-await-of`, …).

**Related walls, named and not owned here:**

- `extends` clause evaluated at definition: 601, of which 12 are behind top-level `await`.
- computed key at definition: 113.
- static block or static field initializer: 105.
- decorator: 11.

**Not a class gap:** `ir/from-ast: unknown class X` (1,270, plus 62 inside closures) names built-in constructors
(ArrayBuffer 338, Proxy 325, Promise 146, Map 84, …). That belongs to the "built-in globals as values" foundation.

### Overlap (checked 2026-12-06)

- **#7243** (in-progress, c-lead): dynamic-carrier ops (`box`, `__ir_dyn_call_box`, `dyn.construct`) inside
  class-member components on the ordinary pipeline. It does not cover class values on the whole-program path.
  Its pre-dispatch gate says STOP, but only for an idiom overlap with #7354.
- **#7055** (ready, unclaimed): nested-class support pairs on the JS-host prepared-class route. No overlap.
- **#3522** (in-progress, `ttraenkler/codex`, last touched 2026-11-22): extends the ordinary pipeline's
  `PreparedIrProgram` to class and closure units. It never mentions the whole-program producer (`program-source.ts`,
  `prepared-program-required`).
  - **Note to #3522's owner:** this issue adds class unit body producers to the whole-program source producer. Where
    #3522's class-unit lowering can be shared, this issue reuses it instead of copying it. Please reply on the
    coordination PR if your branch changes those seams.

## Yield and next walls (local unlock, sample)

To be measured before code: a local unlock, never committed, of instance and static methods on a sample of the
4,538 rows. The result goes here: pass count, and the next first refusals.

## Implementation Plan

To be written after the yield measurement. It must state:

- the target module;
- how the class gets a home and a carrier value, reusing #7829/#7833's carrier export and home targeting;
- how `export class` and `export { C }` then follow through the same carrier export;
- which duplication it removes;
- a code-quality acceptance criterion next to the correctness criteria.

## Acceptance

To be written with the plan.
