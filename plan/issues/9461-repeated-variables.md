---
id: 9461
title: "`for (var i …)` twice in a function made every number in `i` a dynamic value"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: high
task_type: implementation
area: checker, ir
goal: performance
sprint: current
horizon: m
es_edition: ES5
assignee: ttraenkler/claude
related: [8525, 8886, 9091, 9237]
---

# #9461: Variables that a function declares again

## Problem

`for (var i = 0; …) …; for (var i = 0; …) …` is how JavaScript counted before `let`, and what TypeScript emits for ES5.
Both loops share one variable that exists from the start of the function and holds `undefined` first. So `i` got a slot
for any value, `a[i]` no index that is known to be a number, and `a`, a `Float64Array`, became an object of the realm.

Matrices of 200 × 200 in one function took 784 ms with `var` on linear memory and 5.8 ms with `let` (Node 25,
2026-12-25, d93a200e20, V8 needs 8.9 and 6.9 ms).

## Implementation Plan

Where every use of the variable runs after a declaration that stores into it, no program can tell one variable from one
for each declaration, except by the name that a stored function takes from it. So they are separated before the checker
sees the file, and nothing behind it has a special case.

- `src/checker/repeated-variables.ts` (new), called by `parse-user-source.ts`: finds the names, proves by syntax alone
  that the parts are apart, and hands the new names to `splitVariables` of `js-variable-split.ts` (#8525). The text of
  the file stays, for `toString` and positions.
- A part is the loop with the declaration in its head, or the rest of the block after a declaration, up to the next one
  there. A name keeps its one variable if a use lies outside every part, or in a closure, an `enum` or the initializer
  of a field; if an anonymous function or class is stored into it; if it is a parameter's, `arguments`, a script's global, exported, declared with a type or in another way too (`catch`,
  `let`, a pattern); and everywhere in a file with `with` or direct `eval`.
- Shared instead of copied: `namesIn` (the names a new one must differ from), which `js-retyped-variables.ts` had inline.

Acceptance: `var` and `let` programs are equally fast; random programs answer what Node answers; Octane and Acorn are not
slower.

## Results

| 200 × 200 matrices in one function, best run | before | after | V8 |
| --- | --- | --- | --- |
| linear memory | 784 ms | 5.8 ms | 8.9 ms |
| WasmGC | 434 ms | 6.9 ms | 8.9 ms |

- 50,000 random functions with nested loops, `try`, `switch`, closures, stored functions and shadowing, 2,570 of them
  separated (and 111,000 without stored functions, 12,000 separated): the separated source does in Node what the source
  does.
- 385 more, compiled with this change and with main on both backends: no function answers differently. Another 142
  trapped with both.
- Only nodes around the word `var` are visited, so that the 9 MB of `typescript.js` take 16 ms beside a parse of 750 to
  1,000 ms. The first version visited all and exceeded the budget of `check:harness-compile-budget` in the merge queue
  (270,014 of 266,744 traversals, main alone needs 266,095); it is 266,122 now.
- `check:speed`: Octane and Acorn within the noise (deltablue and navier-stokes 1.00, splay 1.09 times as fast, the rest
  compiles to the same code).

## What changes besides speed

TypeScript refuses `var x = 1; var x = "a";` without declared types, because it is one variable. Where the parts are apart
the program now compiles and does what it does in JavaScript.

## Review

An adversarial review with fresh context found a wrong `f.name` for `var f = () => 1; …; var f = () => 2;` (kept as one
variable now), wrong names in an `enum` and in JSX tags (fixed), a quadratic search for the parts (one pass now) and a
number stated too high in this file (corrected). It found no other wrong answer.

## Not in here

- A use after the loop (`return i`) keeps the one variable, and so does `var i; for (i = 0; …) …; for (i = 0; …) …`.
- Typed arrays in a module's `var`, and those passed to a function: the next issue.
