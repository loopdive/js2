---
id: 9842
title: "Ask for a property under a well-known symbol only where the program can reach the symbol"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays, instanceof, symbols
goal: npm-library-support
sprint: current
---

# #9842 — Ask for a property under a well-known symbol only where the program can reach the symbol

## Problem

A program that names `Symbol` anywhere paid for the settings a program may make under a well-known symbol:

| per operation, ns | Node | no `Symbol` | with `Symbol`, before | after |
| --- | ---: | ---: | ---: | ---: |
| `a.slice()` | 4 | 74 | 173 | 87 |
| `a.concat("d")` | 95 | 99 | 263 | 124 |
| `a.concat([i])` | 79 | 186 | 447 | 209 |
| `a.map(f)` | 20 | 82 | 169 | 95 |
| `x instanceof A` | 10 | – | 90 | 46 |

`slice`, `map`, `filter`, `concat` and `splice` read `Array[Symbol.species]` (a getter, found by a walk and called),
`concat` reads `@@isConcatSpreadable` of every operand, and `instanceof` reads `@@hasInstance`, although nearly no
program defines one. In 132 sample calls of npm packages, 19 make such lookups on functions, up to 38 in one call of
decimal.js (own counts, main of 2026-12-26 with PR 9594).

## Implementation Plan

`ProgramObjects.regexpSymbolMethods` (#8389) already answers which of the RegExp symbols a program can reach. It becomes
`reachableSymbols`, the same fact for every well-known symbol, and moves from `source-plain-objects.ts` to
`objects/well-known-symbol-reads.ts`, beside the other facts about symbols. `reachesSymbol(objects, name)` replaces
`mayReplaceSymbolMethod`.

- `dynamic-array-species.ts`, `dynamic-typed-array-species.ts`, `dynamic-promise-capability.ts`: a constructor that is the
  realm's own answers itself without the read of its species, unless the program reaches `@@species`. Any other
  constructor is asked as before: a class that extends `Array` inherits the getter.
- `dynamic-array-concat.ts`: IsArray decides, unless the program reaches `@@isConcatSpreadable`.
- `dynamic-function-operations.ts`: `instanceof` runs OrdinaryHasInstance on a callable right side, unless the program
  reaches `@@hasInstance`. A right side that is not callable takes the path it took.

What reaches a symbol:

- `Symbol.<name>`, and the words `species`, `isConcatSpreadable` and `hasInstance` anywhere, as nothing else has a member of
  that name.
- `Symbol` handed on: all symbols. That is any use that may give the program `Symbol` itself: `var S = Symbol`,
  `Symbol[k]`, an unknown member such as `Symbol.valueOf()`, the `constructor` of `Symbol()` or `Symbol.<name>`, or a
  read off the global object. New: a comparison with `Symbol.prototype`, as in the `typeof` helper of Babel, hands
  nothing on.
- `Reflect.ownKeys` and its like, also as `Object[k]` or `Reflect[k]`: every symbol a built-in has a property for. New:
  not where only a library of js2 calls them, which hands no symbol to the program; and not `@@isConcatSpreadable`, which
  no built-in has.
- A proxy: all symbols.
- A program that does not name `Symbol` reaches no RegExp symbol.

Not seen: a program that keeps a symbol in a variable, reads `Symbol` as its `constructor`, and makes the name of the
member at run time (`s["constr" + "uctor"]["spe" + "cies"]`). Its own `@@species` is then ignored. Seeing it would mean
giving up in every program with a symbol and a computed key, so nearly all of them.

### Acceptance criteria

- [x] No separate survey for the new names: one fact, one function, asked by all sites.
- [x] Results as in Node for each way to a symbol, and for what holds without one
  (`tests/issue-9842-unreached-symbols.test.ts`).
- [x] The operations above cost at most 1.2 times what they cost in a program without `Symbol`.

## Result

Two builds in one process, alternating, before (main 59b09226d) and after: graphemer 1.71x, bignumber.js 1.07x to 1.36x,
decimal.js 1.13x to 1.26x, big.js 1.02x to 1.14x, deepmerge 1.14x to 1.15x, tinycolor2 1.05x to 1.08x, define-properties
1.11x, dequal 1.00x to 1.01x. A program that names no `Symbol` keeps its size.

A review with fresh context found RegExp methods that trapped in programs without the name `Symbol`, and ways to
`Symbol` that were missed (`Symbol.valueOf()`, the `constructor` of a symbol, `Object[k]`). All are repaired and have a
row in the test, except the one under "Not seen".
