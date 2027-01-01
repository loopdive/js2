---
id: 10899
title: "Octane's DeltaBlue: fields that only a constructor fills, and small functions over lists in loops"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays, classes
goal: performance
sprint: current
related: [10837, 10028, 9205, 9936]
assignee: "ttraenkler/claude-octane"
layer-budget-allow-middle:
  count: 112
  reason: "2027-01-01: a pass of its own: no analysis knew yet which fields nothing writes after the constructor"
---

# Octane's DeltaBlue: fields that only a constructor fills, and small functions over lists in loops

## Problem

With arrays of instances (#10837) DeltaBlue takes 0.139 ms per run, V8 0.067 to 0.075 ms (2027-01-01, Node 22). Its
`Plan.execute` runs over a list through two small methods, `plan.constraintAt(i)` and `OrderedCollection.at(i)`:

- Each access of a list that may grow has an arm for elements outside of its vector. The arm is marked as rare, but the
  inliner counted it, so `at` was too large to be copied (36 instructions, budget 35).
- `this.v` and `this.elms` were read again for each element, because a loop that calls something may write any field. No
  code of the program writes them after their constructors.

## Implementation Plan

Target structure:

- `src/ir/passes/inline-small.ts`: what stands in an arm marked as rare counts neither as an operation nor for the
  budget of the caller, up to 48 instructions.
- `src/ir/passes/steady-fields.ts` (new), on the whole program behind the inliner:
  1. `a = new C(prototype, null); a.items = list;` becomes `a = new C(prototype, list);` if nothing else has the
     instance in between.
  2. A name that no `class.set` of the program writes, and that no constructor behind a `class.new` may write, is steady.
  3. Reads of it get the mark `isSteady`.
- `src/ir/core/operations/objects.ts`: a marked read depends on no memory (`unless`). The passes that remove repeated
  reads and move them out of loops ask that table, so none of them changes.
- `src/ir/passes/hoist-invariants.ts`: what a loop does first runs in any case, so the casts between such reads may leave
  it too, and with them the whole chain `this.v.elms`.
- `src/ir/passes/instance-uses.ts`: `isViewOf` replaces the test for a view that both passes need.

The program of a shared runtime is left out, because other modules may write its fields.

Acceptance criteria: DeltaBlue at least 5 % faster, no other benchmark slower through its code, no case of a pass
beside the operation table, the answers of the engine for constructors that hand out, read or write their object again.

## Result

Medians of 12 to 24 alternating processes against #10837 on Node 22 (2027-01-01):

| Benchmark     |                ms per run | Difference    |
| ------------- | ------------------------: | ------------- |
| deltablue     |            0.139 to 0.118 | -14.4 % (±0.4) |
| richards      |                     0.077 | 0.0 % (±0.2)  |
| raytrace      |                     0.485 | +0.5 % (±7.7) |
| navier-stokes |              2.91 to 3.09 | +6 % (±0.2)   |
| splay         |                     0.550 | +1.7 % (±3.4) |
| crypto        |                      3.01 | 0.0 % (±0.6)  |
| earley-boyer  |                      6.82 | -0.3 % (±2.3) |
| box2d         |                      5.33 | +0.8 % (±9.9) |

The pass is linear: 8,000 instances in one buffer take 0.07 s. Rare arms of up to 192 instructions per caller are free of its
size budget, so functions with hundreds of such calls stay bounded.

Of DeltaBlue, the inliner gives 5.0 % (±1.5), the fields about 2.6 %, and the casts that leave loops 7.8 % (±0.2).

**navier-stokes** loses by where V8 puts its machine code, not by other instructions. All of the loss is in `lin_solve`.
The old body of `lin_solve` in the new module is as slow as the new one (3.08 ms), and the new body in the old module as
fast as the old one (2.91 ms). A second, equal copy of another function (`advect`) in the old module makes the same
`lin_solve` take 4.03 ms. On Node 24 the two builds differ by 1.4 %. A Wasm module has no say in this.

Tests: `tests/issue-10899-steady-fields.test.ts`.

Not done: a constructor that runs as a function of its own (`new` in several places) still writes its fields there, so
they are not steady.
