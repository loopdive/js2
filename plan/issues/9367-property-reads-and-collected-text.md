---
id: 9367
title: "npm packages: a read of a built-in function walks the general lookup, and a local that collects a text adds the general way"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: low
task_type: performance
area: ir
language_feature: property-access
goal: performance
related: [8624, 9332, 9158, 7739]
---
# #9367 — Reads of built-in functions, and locals that collect a text

## Problem

A profile of 138 sample calls of the npm corpus (Prepared path, WasmGC, 2026-12-25) spends about 20 % in finding
properties by name. Three causes:

- `js.object.get` reads an own data property without the kernel's lookup, but not on a built-in function, and not on an
  object the realm holds in part (`Number`, `Object`). `Number.isFinite` took the whole lookup, though the property is
  stored right there. Only a miss on such an object is unknown.
- A miss on such an object is compared with every listed object and key through `__object_is`, which asked for the kind of
  both operands five times (number, Boolean, BigInt, string, object) before it compared two objects or two strings.
- The front end gives a `var` of a loop head or block that is used outside it a carrier. `n += part` then runs the
  general addition for each part, though a string is on one side. The kind flow of #8624 knows the answer, but ran only
  in functions that call string methods, and joined all stores of a local, also the `undefined` a hoisted `var` starts as.

## Implementation Plan

- `hinted-data-get.ts`: test for a partial object, and for a built-in function, after the own table instead of before it. A built-in
  carrier that is not the realm's own function (a copy, a foreign one) still takes the lookup, which refuses it.
- `object-same-value-body.ts`: SameValue of the native carriers uses the ordered families that strict equality has; the
  number rule is the only difference. `returnIfSameReference` of `native-object-same-value.ts` goes.
- `isHeldObject` (`emit-idioms.ts`): comparing with an object the realm holds is one reference comparison. It replaces
  the calls of SameValue at these places and the two copies of the idiom in `global-key-bodies.ts` and
  `realm-regexp-replace.ts`.
- `string-answer-flow.ts` becomes `carrier-kind-flow.ts` and runs in every function. A read of a slot holds what the
  stores that reach it left there (`slotSsaOf`), not what any store left. A worklist judges a value again only when
  something it reads grows, so the time stays linear. `prepared-value-flow.ts` solves a similar graph, but only with
  edges that pass kinds on; a sum needs both its operands at once. `number-slots.ts` takes the unboxed slots out of
  `direct-string-calls.ts`, which keeps the string calls alone.

Acceptance: the answers of the JS engine for reads, SameValue of every pair of kinds, and collected text on both
backends; no second copy of the SameValue dispatch over native carriers.

## Result

Sample calls, each the minimum of alternating processes, against main 659a5b1da:

| Call | ns before | ns after |
|---|---|---|
| kind-of[5] | 927 | 519 |
| kind-of[1] | 1,069 | 623 |
| is-number[1] | 85 | 55 |
| dset[0] | 2,511 | 1,770 |
| dlv[1] | 448 | 333 |
| has-symbols[0] | 75 | 59 |
| arg[0] | 5,465 | 4,631 |
| deepmerge[0] | 19,438 | 16,893 |
| clsx[0] | 1,258 | 1,094 |
| cookie[0] | 1,662 | 1,447 |

All 136 calls together are about 6 % faster in the geometric mean, measured before the test of forged carriers was added
(it costs about 10 ns per read of a built-in's own property). No call was slower when measured again with 8 rounds, no
answer was wrong. Compile time of a function with 3,000 joined stores is unchanged (6.3 s before, 6.1 s after), and the
modules of the 70 packages are 0.5 % smaller together.
