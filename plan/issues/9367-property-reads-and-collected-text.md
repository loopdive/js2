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

- `hinted-data-get.ts`: test for a partial object, and for a built-in function, after the own table instead of before it.
- `object-same-value-body.ts`: SameValue of the native carriers uses the ordered families that strict equality has; the
  number rule is the only difference. `returnIfSameReference` of `native-object-same-value.ts` goes.
- `isHeldObject` (`prototype-receiver-bodies.ts`): comparing with an object the realm holds is one reference
  comparison. It replaces the calls of SameValue at these places and the two copies of the idiom in
  `global-key-bodies.ts` and `realm-regexp-replace.ts`.
- `string-answer-flow.ts` becomes `carrier-kind-flow.ts` and runs in every function. A read of a slot holds what the
  stores that reach it left there (`slotSsaOf`), not what any store left. `number-slots.ts` takes the unboxed slots out of
  `direct-string-calls.ts`, which keeps the string calls alone.

Acceptance: the answers of the JS engine for reads, SameValue of every pair of kinds, and collected text on both
backends; no second copy of the SameValue dispatch over native carriers.

## Result

136 sample calls, each the minimum of alternating processes, against main 659a5b1da: about 1.06 times faster in the
geometric mean. The gains were confirmed with 6 rounds, and the apparent losses of the first pass were gone with 8.

| Call | ns before | ns after |
|---|---|---|
| is-number[1] | 83 | 42 |
| kind-of[5] | 915 | 491 |
| kind-of[1] | 1,055 | 573 |
| has-symbols[0] | 74 | 51 |
| dset[0] | 2,441 | 1,730 |
| dlv[1] | 448 | 333 |
| cookie[0] | 1,634 | 1,404 |
| clsx[0] | 1,229 | 1,061 |
| deepmerge[0] | 18,828 | 16,488 |

Module size of the 70 packages together: 0.5 % smaller.
