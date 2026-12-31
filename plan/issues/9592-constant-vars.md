---
id: 9592
title: "A typed array whose length is a `var` that never changes checks every index"
status: done
created: 2026-12-25
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: performance
sprint: current
horizon: s
es_edition: ES2015
assignee: ttraenkler/claude
related: [8886, 9461, 9472]
---

# #9592: Variables that nothing writes again are constants

## Problem

`var N = 200; var a = new Float64Array(N * N);` in a module gives the array a length that no proof knows, so that each
access checks its index. `staticIntegerRange` follows a name only to a `const`. With `const N` the same program has no
checks in its loops. Measured on main c3ff185da4, 2026-12-31.

## Implementation Plan

- `StaticIntegerRangeContext` gets `keepsInitializer`: every read of the variable finds the value of its initializer or
  throws. The range proof asks it once per variable that is no `const`. Contexts without it answer as before.
- `sourceNumberVectors` has the two halves of that answer (`isInitializedLocal` or `isInitializedInModule`, and no other
  write), spelled inline for typed arrays. They become one `keepsInitializer`, used for both. The one of
  `proven-types.ts`, asked before the program has hoisting facts, becomes a function that `typedArrayVectors` shares: both
  have to agree on the lengths, or the object flow makes structs of arrays that are meant to be memory.
- The modules that ask for ranges there get the one context `ranges` in place of a `{ oracle }` built at each call.
- The answers known so far are kept per set of facts, so that a context without the new answer cannot hide it.
- `lowerLength` lowers the source of a known length too: a `let` or `const` read too early throws.

Acceptance: the program with `var` is as fast as the one with `const`, whose code stays the same; a variable that is
written again or a `var` that may be read too early is no constant; no second copy of the question; no new traversal.

## Results

The Rust comparison's `numbers.js`, unchanged, Node 25 on an x64 cloud box, 2026-12-31, best run in ms. V8 as measured
on 2026-12-25 on the same kind of box:

| | main | after | the same with `const` | V8 |
| --- | --- | --- | --- | --- |
| matrices, linear memory | 14.6 | 5.8 | 5.7 | 9.5 |
| matrices, WasmGC | 10.9 | 6.6 | 6.5 | 9.5 |
| sieve, linear memory | 3.3 | 2.8 | 2.8 | 3.9 |
| sieve, WasmGC | 3.8 | 3.1 | 3.1 | 3.9 |

`check:speed` compiles the eight programs of the speed lane to the same code, and so does the program with `const`.

## Review

An agent with fresh context compared about 1,200 results with Node and main, and found one fault, fixed here: on an
import cycle another module can call a function that reads a `var` of this one before it is set, and
`isInitializedInModule` does not look there. It gets the module exports now, which know (`mayBeReadEarly`). After the
fix the programs differ from main only in 14 results that are right now, all of a `const` read too early.

It also asked to fold `isConst` into `isConstantDeclarationList` and to give the projected tables the same `ranges`, which
is done. The two functions `keepsInitializer` stay apart: `proven-types.ts` answers before hoisting and the order of
modules are known.

Older and open: `if (c) var n = 5; else …n…` traps, because `bindingContainer` (`function-hoisting.ts`) takes the whole
`if` for the place the `var` is bound in.
