---
id: 8787
title: "Prepared path: a hash loop over a string is refused, because a bitwise operator beside an integer does not convert a dynamic operand"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: operators
goal: ir-full-coverage
sprint: Backlog
related: [3741, 3758, 7490]
# Not on main yet, so not in `related`: 8788 (an index stored into a number), found with it.
---

# #8787 — `h = (h * 31 + s.charCodeAt(i)) | 0`

## Problem

```js
export function hash() {
  const s = "abc";
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}
```

On main (2026-12-23) `standalone` refuses the program: `Phase 1 requires matching operand types for '|'`. It is an
internal error and not a refusal by name, so no function takes the abort body for it.

| In the loop, in a script on main 295ffe8b08 | Main |
| --- | --- |
| `h = (h * 31 + s.charCodeAt(i)) \| 0`, the same through `const c`, with `Math.imul(h, 31) +`, with `& 255`, with `0 \|` on the left | the compiler throws |
| `h = ((h << 5) - h + s.charCodeAt(i)) \| 0` | the compiler throws |
| `h = s.charCodeAt(i) \| 0` | the compiler throws |
| `h = (h * 31 + v) \| 0` with an untyped parameter `v` | the function is refused by the same name |
| `h ^= s.charCodeAt(i)`, `h \|= …`, `h ^= v` | the function is refused: `bitwise compound-assignment RHS must be a scalar (#3741)` |
| `h = h * 31 + s.charCodeAt(i)`, `h = h ^ s.charCodeAt(i)`, `(…) >>> 0`, `~s.charCodeAt(i)`, `h += s.charCodeAt(i)`, `(h * 31 + s.length) \| 0` | works |

## Cause

`s.charCodeAt(i)` is the dynamic value on this path, and so is a `+` with it. `lowerBinary` converts such an operand of a
bitwise operator. But where one operand is an integer already (`| 0`, `& 255`), or the operator is a compound assignment, from-ast
takes the short way that lowers the operands itself (`lowerBitwiseOperand`, `src/ir/from-ast.ts`). It takes only `f64` and `i32`, and
repeats the verdict `lowerBinary` gave a non-scalar operand when it was written: a refusal where the checker proves a gap, else a
plain `Error`. Since then `lowerBinary` has learned the conversion, and the copy of its verdict has not.

The refusal of `h ^= …; h = Math.imul(h, 16777619)`, `compound assign RHS has no numeric carrier (got dynamic)`, is a third
place with the same gap (#7490).

## Implementation Plan

- `lowerBitwiseOperand` converts an operand on the carrier as `lowerBinary` does on the Prepared dynamic lane, with the same
  function: one ToNumeric, then the ToInt32 the operator applies anyway. No second conversion beside it.
- Its copy of the verdict goes: what is still not a scalar is refused by name, never by a plain `Error`.
- The two callers, the binary operator and the compound assignment, share it already, so `^=`, `|=` and `<<=` are repaired at the
  same place. If the third place (`compound assign RHS has no numeric carrier`) can ask it too, it belongs here, else to #7490.
- The order of the conversions matters: both operands are evaluated before either is converted, and a BigInt beside a number
  is a TypeError.

Not tried yet.

### Acceptance

- The rows of the table agree with Node, at top level and in a function, also with an object whose `valueOf` writes a
  variable or throws, a BigInt, a string, `NaN` past the end of the text, and values beyond the int32 range.
- `scripts/prepared-byte-identity.mts`: no row that compiled before changes. The short way without a dynamic operand keeps its
  code, since it is there for speed.
- The hash loop is compared with the same loop on a typed string: the conversion may cost, the short way must stay.
- Quality: one conversion for operands of bitwise operators, no copied verdict.
