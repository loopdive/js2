---
id: 8426
title: "A Symbol key that RegExp.prototype does not own"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: Symbol.toPrimitive, RegExp.prototype
goal: ir-full-coverage
depends_on: [8431]
related: [7807, 7839, 8350, 8411]
assignee: "ttraenkler/claude-lead"
---

# #8426 -- A Symbol key that RegExp.prototype does not own

## Problem

On the Prepared path (standalone) a program that uses `Symbol` aborts wherever it converts a RegExp, since ToPrimitive
first reads `@@toPrimitive`. The realm does not know that `RegExp.prototype` has no such property. Seen 2026-12-22 on
#8424's branch:

| Program | node | Prepared |
| --- | --- | --- |
| `var s = Symbol("a"); String(/a/g)` | `/a/g` | run-time abort without a name |
| `String(/a/[Symbol.toPrimitive])` | `undefined` | abort "a Symbol.toPrimitive key reaches an unmodelled builtin object" |
| `r[Symbol.toPrimitive] = f; String(r)` | f's answer | the same abort, at the write |

## Cause

The catalog row of `%RegExp.prototype%` is `identityOnly`: a miss of an own key it does not list aborts.
`initialStringKeys` (#7807) makes the row complete for string keys; there is no such statement for Symbol keys. The row
now lists all five Symbol keys of §22.2.6 (`match`, `matchAll`, `replace`, `search`, `split`), so it could be.

## Implementation Plan

The kernel already answers "is a miss of this Symbol certain?" in one place (`symbolStorageIsComplete`), with one
well-known Symbol proven for one object: `@@toPrimitive` on `%TypedArray%.prototype`, written into the resource module.

- `native-realm-catalog.ts`: the proofs become a table by object id, `ABSENT_SYMBOLS`, next to `DEFAULT_ITERATORS`.
  `%RegExp.prototype%` lacks every well-known Symbol but the five of its methods. A method the realm leaves out
  (`heldSymbolKeyedValues`) is not in the table, so a read of it keeps its abort.
- `native-builtin-functions.ts`: the `%TypedArray%` special case goes, the table answers.
- `js.object.key-path-unresolved` and the own-miss abort both ask `symbolStorageIsComplete` already: no change there.
- `NativeBuiltinFunctionRequirements.symbolKeys`: the test is emitted only where a program can hold a Symbol, so a
  program with a RegExp and no Symbol keeps its bytes.

PR 8402 (#8350) states the same for constructors, whose Symbol keys the catalog lists whole. It touches the same
function; the two clauses are independent.

Criteria: the three programs above agree with node; no per-object special case is left in the kernel; programs without
`Symbol`, or without a RegExp, keep their bytes; no file loses its pass.

## Result

- Census on the Prepared path, real harness, 2026-12-22, on e823d9da10, 706 files: RegExp and the String methods that take
  one, with 60 sampled files of Symbol, Date and TypedArray. 383 pass. All 348 that passed in an earlier census of this
  stack still pass, and 6 pass that failed: `matchAll/regexp-matchAll-is-undefined-or-null.js`,
  `replaceAll/getSubstitution-0x0024-0x003C.js`, `-0x0024N.js`, `-0x0024NN.js`, `replaceAll/searchValue-tostring-regexp.js`
  and `staging/sm/String/IsRegExp.js`.
- 31 of the 60 sampled files do not pass and had no earlier result. On the branch below (862f6014b7) all 31 fail as well.
- Size: a program with a RegExp and `Symbol` grows by 296 bytes (89,448 to 89,744); one with a typed array and no `Symbol`
  shrinks by 44; the others of 17 compared are identical by hash.
- Merged in after the census: #8424's fix for modules without top-level code, which no file of the census is.
