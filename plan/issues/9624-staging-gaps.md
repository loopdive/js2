---
id: 9624
title: "Prepared path: general gaps that the staging tests of test262 showed"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: medium
feasibility: medium
reasoning_effort: high
task_type: bug
area: ir
es_edition: multi
goal: ir-full-coverage
sprint: current
related: [8887, 7732, 8589, 8593, 8337, 8587]
---

# #9624 — general gaps that the staging tests showed

## Problem

Nearly every file of `staging/sm` that still fails has a cause of its own (measured on 2026-12-25, main d281d98a00 with
the open PRs). These are the causes that ordinary programs meet too. Each ended the program or refused it:

| Program | Before |
| --- | --- |
| `BigInt(1e19)` | run-time abort outside [-2^63, 2^63) |
| `o instanceof F.bind().bind()` | run-time abort |
| an `exec` that answers a proxy (#8887), a RegExp method called on a proxy | run-time abort |
| `new Array(...list)`, `new C(...list)` where `C` holds a built-in | run-time abort |
| `String.fromCharCode.apply(null, codes)` with more than 10,000 codes | run-time abort |
| `return new Proxy(…)` in a derived constructor | run-time abort |
| `delete a?.b` | compile error |

## Implementation Plan

- `bigint-realm-bodies.ts`: `js.object.bigint-from-number` is exact for every integral number. It writes the mantissa's
  limbs and reuses `canonicalCarrier` of the arithmetic, whose locals become `resultLocals`. The range test and the abort
  in `dynamic-bigint.ts` go.
- `dynamic-bound-construction.ts`: the walk of a bound constructor (`unwrapBound`) also serves `instanceof`, which stops at
  a bound function with a @@hasInstance method of its own. InstanceofOperator is written once per site instead of twice.
- RegExp family: reads and writes of the receiver and of `exec`'s answer go through `getNamedOf` and `objectOperation`,
  which are the realm's own bodies in a program without proxies. The aborts go.
- `new-target-survey.ts`: the callee of `new C(...list)` counts like the target of `Reflect.construct`.
- `dynamic-function-methods.ts`: the limit of a list is 120,000, about V8's, and past it a RangeError as in V8.
- `optional-chain.ts`: a chain has an end (`ChainEnd`), what it does with its last member: read it, or delete it.

Acceptance: each program above agrees with node, a program without them keeps its bytes, and each part reuses what is there.

## Result

`tests/issue-9624-staging-gaps.test.ts` agrees with node. Eight files of `staging/sm` more pass: BigInt/Number-conversion-rounding,
Function/{function-bind,has-instance} and RegExp/{match,replace,search,split}-trace, RegExp/toString.

Sizes in bytes, main d281d98a00 against this change (2026-12-26):

| Program | Before | After |
| --- | --- | --- |
| without any of the features, optional chains, derived classes | same | same bytes |
| `instanceof` of a bound function | 43,548 | 43,228 |
| the same, with `Symbol.hasInstance` | 69,676 | 69,459 |
| BigInt arithmetic | 80,247 | 80,418 |
| RegExp methods beside a proxy | 202,717 | 215,072 |
| `new A(...list)` | 562,756 | 564,260 |

RegExp methods beside a proxy call the program's shared [[Get]] and [[Set]], which ask for a proxy first.
