---
id: 8784
title: "Prepared: `delete root.toString` is not seen where the program never names `Object.prototype` (NaN for a TypeError)"
status: in-progress
assignee: ttraenkler/session-j
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
sprint: current
feasibility: easy
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [7671, 8758, 8783]
---

# #8784 — a delete the realm does not notice

## Problem

```js
const root = Object.getPrototypeOf({});
delete root.toString;
Number({}); // TypeError: Cannot convert object to primitive value
```

On the Prepared path (main 60e79b10b5, 2026-12-23) this is NaN, and `"" + {}` is "[object Object]": a wrong answer.

Measured by single programs: `Reflect.deleteProperty(root, "toString")` and a delete with a computed key were right
already. Only the delete that spells the key was wrong, by member or by literal, also after the program had replaced the
method.

**Cause.** `programObjects` (`src/ir/objects/source-plain-objects.ts`) decides from the source whether the realm holds
the Object family, and with it the conversion methods of `Object.prototype`. A spelled delete of one did not count.
`Object.getPrototypeOf({})` is folded, so the program seems never to name `Object`. The realm then holds no `toString`,
the delete finds nothing, and the conversions answer "[object Object]" for the method they believe was left out.

## Implementation Plan

- `source-plain-objects.ts`: a spelled delete of a conversion method of the root (`objectPrototypeConversion`) adds the
  Object family, like the presence test `"valueOf" in o` beside it. The key is read by `memberWrites`, which already
  knows every spelling of a delete's target.
- The first proposal of this issue was an abort in the realm's [[Delete]]. It is not needed: with the family held, the
  delete and the conversions after it are right.
- Code quality: no new key reader, no change to the realm.

## Acceptance criteria

- `Number({})` and `"" + {}` after each spelling of the delete agree with node.
- A program without such a delete keeps its bytes; no test262 file with one loses its pass.

## Not here

`list.length = {}` in such a program still aborts: the length has a conversion of its own (#8783).
