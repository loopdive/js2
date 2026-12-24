---
id: 8951
title: "IR: a typed array over its own ArrayBuffer, or one that is filled, stays a realm array"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: typed-arrays
es_edition: multi
goal: performance
related: [8886, 8890, 8892]
assignee: "ttraenkler/claude-glorp"
origin: "Project lead, 2026-12-24: find out why js2 is slow on the programs of github.com/wasm-fyi/glorp, and improve it"
---

# #8951 — More typed arrays as number buffers

## Problem

glorp holds 198 programs compiled with js2, nearly all of them number code on the typed arrays of a module. On main
(685d94bc6, 2026-12-24, Node 22.24.0, a shared 4-core cloud machine) the Prepared path takes 22x V8's time on WasmGC and
23x on linear memory, geometric mean. The ordinary pipeline takes 5x. All results are right.

#8886 lays such an array out as plain memory if it can prove what the program does with it. It refuses three forms that
these programs use:

| Form | Programs |
|---|---|
| `new Int32Array(new ArrayBuffer(4 * n), 0, n)` | 107, on average 48x V8's time |
| `X.fill(v);` | 22 |
| `X[i] = c ? 1 : -1` (the type of the value is a union of literals, not `number`) | 5 |

## Implementation Plan

| Step | Where |
|---|---|
| a view of an `ArrayBuffer` that is made in the constructor's argument: the memory has no name, so no other view of it exists | `allocationIn` and `describe` in `src/ir/dynamic/source-number-buffers.ts` |
| the statement `X.fill(v)` is a proven use, where the members of the array are the realm's | `isProvenUse`, same file, with the rule that `length` already has |
| its lowering, a loop of `buffer.set`; the store there now also decides how a stored value is lowered, which `from-ast.ts` did | `src/ir/arrays/number-buffer-lowering.ts`, on `placeLoop` of #8537 |
| a stored value may also be what `isNumber` proves | `storesAsNumber`, one rule for a store and a fill |

A view that does not fit its memory throws at run time and keeps the realm array. So do `fill` with a start or an end, a
`fill` whose answer is used, memory with `maxByteLength`, and memory that has a name.

**Acceptance:** the two tables of `tests/issue-8951-more-number-buffers.test.ts` on both backends; every glorp program
keeps its result. No second copy of the store conversion or of the test programs' harness.

## Not here

An index that was itself read from an integer array, which keeps 68 of the programs from being fast, belongs to the
thread "Speed up linear memory number loops". An array that is passed to a helper function follows in an issue of its own.

## Result

All 198 programs, geometric mean of the time against V8 for the same source (2026-12-24, Node 22.24.0, `wasm-opt -O3`,
a shared 4-core cloud machine, so only roughly right). Every result is the expected one before and after.

| Prepared path | Before (685d94bc6) | After |
|---|---|---|
| WasmGC | 22.4x | 8.4x |
| linear memory | 23.5x | 9.0x |

The 805 programs of `scripts/prepared-byte-identity.mts` compile to the same bytes as before.

## Review (2026-12-24)

An agent with fresh context ran 294 programs of its own on both backends against Node.

| Finding | Outcome |
|---|---|
| `new Int32Array(new ArrayBuffer([16]))` took the array literal for the elements | Fixed: the view is a type of its own; in the test |
| memory larger than an engine allocates did not throw | Fixed: `MAX_VIEWED_BYTES`; in the test |
| `arrays/` imported a value from `dynamic/`, and the lowering parsed the call again | Fixed: `fillOf` |
| the call was matched where every method call passes, a second table of element sizes, a wrapper for a constant, formatting, the size of `from-ast.ts` | Fixed |

Two tests of `issue-8537-number-vector-callbacks.test.ts` ("leaves a let declared …") fail under Node 22 on main as well.
