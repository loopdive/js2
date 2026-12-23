---
id: 8723
title: "A String written to a TypedArray element through a built-in aborts on the Prepared path"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: medium
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: Current
task_type: bugfix
area: ir
language_feature: typed-arrays
goal: ir-full-coverage
related: [8120, 8370, 8518, 8581]
---

# #8723 -- A String written to a TypedArray element through a built-in aborts on the Prepared path

## Problem

Found in the review of #8581 (2026-12-23):

| program (`var t = new Uint8Array(2)`) | node | Prepared path |
| --- | --- | --- |
| `Array.prototype.fill.call(t, "7")` | `7,7` | aborts |
| `Array.prototype.fill.call(t, true)` | `1,1` | aborts |
| `Array.prototype.fill.call(t, { valueOf: function () { return 7; } })` | `7,7` | aborts |
| `t[0] = "7"`, `t[k] = "7"`, `Reflect.set(t, 0, "7")` | `7,0` | `7,0` |
| `t.fill("7")` | `7,7` | `7,7` |

Every built-in of `Array.prototype` that writes by [[Set]] is affected, `splice` and `unshift` among them. The first
three rows were run on #8581's branch, the others need no change.

TypedArray [[Set]] (§10.4.5.5, TypedArraySetElement §10.4.5.16) converts the value with ToNumber (ToBigInt for a BigInt
array). The realm's element write (`realm-typed-array-access.ts`) runs in the kernel, below the conversions of the
program, so it takes only values that need none and aborts for the others:
"typed-array-element-write-of-an-unconverted-value".

## Acceptance criteria

- The calls above answer what node answers, an object with `valueOf` converted once and in the specified order.
- The conversion is one step before the kernel's write, shared by every built-in that writes by [[Set]]; no copy of
  ToNumber in the kernel.
- No pass of the current edition is lost, and programs without a TypedArray keep their bytes.
