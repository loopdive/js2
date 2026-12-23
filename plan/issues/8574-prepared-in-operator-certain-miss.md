---
id: 8574
title: "IR path: `in` and Reflect.has answer a miss by the same proof as a member read"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7354
assignee: ttraenkler/session-g
depends_on: []
related: [7692, 7934, 8250, 8541, 8559]
---

# IR path: a certain miss of `in` and Reflect.has

## Problem

The realm holds built-in objects member by member, so a key that is not found may name a member it left out. `1 in {}`
in a program that may hold a String object, `"push" in {}` and `id("x") in []` therefore stop at run time with
"property presence can depend on unpopulated realm properties". Two rules cause it:

- a miss under a constant key is refused without a check;
- a miss under a computed key (#8250) is proved by `js.object.computed-known`, which gives up at every built-in object
  on the chain but Object.prototype.

A member read of the same key has the exact answer: `js.object.unheld` (#7692) asks whether a member the realm left
out would answer this key on this chain. Two ES2016 files stop here: `reverse/length-exceeding-integer-limit-with-proxy`
(after #8559) and `Proxy/has/trap-is-null-target-is-proxy`.

## Implementation Plan

- `ordinaryHasProperty` (`src/ir/program/dynamic-object-statics.ts`): a miss under a string key, constant or computed,
  is `unlessUnpinned(…, "read", …)`, the check a member read makes. Symbol keys keep their check (#7934).
- Remove `js.object.computed-known`: its body, its realm row, its declaration and its manifest entries. Nothing else
  used it.

### Acceptance criteria

- Correctness: the cases in `tests/issue-8250-computed-property-presence.test.ts` agree with node; a key that names a
  left-out member still aborts; no test262 file that uses `in` or `Reflect.has` is lost.
- Quality: one proof of absence for reads and presence tests; `src/` gets smaller.

## Result (2026-12-22)

test262, Prepared path, standalone, the 281 files outside Temporal and TypedArray that use `in` (not a for-in head) or
`Reflect.has`; base main `151b6e55`, head this branch before the merge of main: 93 to 116 pass, none lost. Gained: 17 of
`Array/prototype/sort/precise-*`, `reverse/get_if_present_with_delete`, 4 of `statements/class/definition`,
`Proxy/has/trap-is-undefined`.

`src/` is 78 lines shorter. The two ES2016 files need #8559 and an ordinary object whose prototype is a proxy as well.

The review of 2026-12-22 found `"stack" in new Error("m")` answering `false` (already on the base: a constant key
outside the catalog skipped the check). It stops now, as a read of `stack` does. `"resize"` under a key known only at
run time answers `false` on an ArrayBuffer, as every read of it does: the realm has no resizable buffer yet, and
declares the member absent on purpose (#7978); #8571 adds it.

Two expectations changed because the answer is node's now: `"get" in {}` in a program with a Map (this issue), and
`new Set("ab")` in the same file, which already answered on the base (#8129).
