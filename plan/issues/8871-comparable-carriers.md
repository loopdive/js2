---
id: 8871
title: "Prepared path: a closed module types JavaScript values eqref, and a record site tests its receiver once"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [7354, 7983, 8773, 8835, 8857]
---

# #8871: cheaper type tests in Prepared code

## Problem

After #8857 the hot code of Octane's richards and deltablue is a row of type tests. The machine code of V8 (node 22.24)
does more for each of them than the test needs:

- `ref.test` of a type with subtypes, on an operand typed `anyref`, first loads the instance type to ask whether the
  reference is a Wasm object at all. On an operand typed `eqref` it does not.
- A cast behind `ref.test; i32.eqz; br_if` keeps its own check. In the arm of `ref.test; if` V8 drops it.
- A named site cast the key it compares with to `HashedString` before each `ref.eq`, which any `eqref` operand does not need.

## Implementation Plan

| Module | Change |
|---|---|
| `comparable-carriers.ts` | new: the last pass of a closed module writes `eqref` for each `anyref`. A closed module makes each of its values itself, and all of those are `i31` or Wasm objects. It is the last pass because the earlier ones recognize the carrier by its kind `anyref` |
| `type-identities.ts` | new: the check that a retyping does not merge two types that a cast or an indirect call tells apart. It was the end of `internalGcCarriers`; both retypings now ask it |
| `internal-gc-carriers.ts` | loses that check; a property-read profile is named after the retyped module |
| `record-site-code.ts` | `whenRecord` holds the test, the cast and the code for a record, for reads and writes. It replaces a negated test with a branch out of a block, and one nesting level goes |

Acceptance: values of every kind through one cold and one warm site agree with node; a program without a record site differs
only in the retyped carrier; Acorn's self-parse is not slower. Code quality: no second copy of the identity check, no new
layout for writes next to the one for reads.

## Result

CPU time per run, node 22.24, both variants interleaved in one process, median of the ratios, on a shared, loaded box
(2026-12-23). Base: `f9ec4f15a3` (#8857).

| Bench | Base, min ms | This change, min ms | Ratio, two runs | Bytes |
|---|--:|--:|--:|--:|
| richards | 2.13 | 1.94 | 0.904, 0.904 | 366,659 → 364,136 |
| deltablue | 6.57 | 6.57 | 0.917, 0.924 | 465,891 → 463,017 |
| crypto | 241 | 233 | 0.968, one run | 588,315 → 588,315 |
| splay | 9.2 to 13.6 | 9.0 to 14.5 | none (noise) | 312,322 → 311,059 |

- The carrier alone: richards 0.943 to 0.955, deltablue 0.967 to 0.975, no byte.
- splay cannot be measured this way: the base against itself gives 0.79.
- Acorn (`tests/dogfood/acorn-prepared-standalone-corpus.mjs`): 23 of 23 trees, 2 of 2 API cases, 3,346,584 bytes on both
  sides. The self-parse takes the same time (minimum 48.8 to 50.2 ms, ratio 0.97 and, in the other order, 0.99).
- `scripts/prepared-byte-identity.mts`, 805 rows: without the retyping pass each row has the bytes of the base. With it 727
  rows change, as every closed program does. All 762 programs that compile keep their length, are valid, and start, throw or
  return as before.

Next: #8835 (`==` of dynamic values, not merged) removes most of the remaining calls of `typeof` helpers.

Merged on 2026-12-24 with #8857 and main `685d94bc61`, without a conflict. The numbers above are from before.

`tests/issue-7984-receiver-paths.test.ts` fails on main (its factory never reaches the counter). With this change it fails
earlier: the test adds a local of type `anyref`, which has to be `eqref` once the test is repaired.
