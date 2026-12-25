---
id: 9167
title: "Prepared path: toString, valueOf and constructor of a number, boolean or string"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES5
goal: ir-full-coverage
sprint: current
related: [8474, 8266, 8600, 8896, 9159]
---

# #9167 — conversion methods of a primitive

## Problem

```js
console.log((4).toString()); // stops: member read 'toString' of a number needs Number.prototype's properties
```

`toString`, `toLocaleString`, `valueOf` and `constructor` of a number, a boolean or a string stop a program on the
Prepared path unless it also names `toFixed`, `Number` or the like. The realm holds a wrapper's prototype only where the
source scan (`programObjects`) finds a reason, and a read of these names was none. It stops two of the playground's four
JavaScript examples (measured 2026-12-24, main 886be969e), and any program may contain such a call.

## Implementation Plan

- `programObjects` (`src/ir/objects/source-plain-objects.ts`) holds the wrapper prototype of each primitive that the
  receiver of such a read may be. The rule for `toFixed` joins it: one set, `readPrimitives`, replaces `readsNumberFormat`.
- `wrappersOf` (`src/ir/dynamic/source-member-owners.ts`) answers which primitives a receiver may be, next to
  `mayReadRootOf`, whose proof (`holdsItsType`) it reuses: a checked type counts only where the value is known to have it.
- No new lowering: the member read already goes through a held prototype.

Acceptance criteria: the tests below agree with Node; programs without such a read are byte-identical; no second scan and
no second type proof.

## Result

- `tests/issue-9167-primitive-conversion-methods.test.ts`. Four older tests expected the stop and now expect Node's
  answer.
- 805 programs of `scripts/prepared-byte-identity.mts`: byte-identical to main 886be969e.
- `export function f(n: number) { return n.toString(); }` with `-O3`: 118,648 to 122,529 bytes. A receiver that is
  provably an object or an array costs nothing.

Not covered: a method taken by a pattern (`const { toString } = 5`) or by a key in a variable (`(5)[k]`), and
`(5n).constructor`. They stop as before.
