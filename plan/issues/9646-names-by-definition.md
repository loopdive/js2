---
id: 9646
title: "A name used for several values has the types of those that a read can find"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
complexity: M
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [9627, 9433, 9117, 8948]
assignee: "ttraenkler/claude-octane"
---

# Names by definition, and what a conversion takes apart

## Problem

A minified program such as Octane's box2d uses one name for a number and then for an object. The analysis (`analysis/object-flow/`) joined all
stores of a name, so `r.x` had receivers of many classes and none became a struct. Also, whatever was converted to text or a number counted as
taken apart by a built-in, with all that it holds: one function used as a key made its whole class hierarchy general.

### Measured (2026-12-26, on b96c7937d9)

box2d: 12 constructors are structs, 808 accesses of fields. By hand, with names split, `Object.defineProperty` and `<` between objects removed:
61 structs, 5,042 accesses.

## Implementation Plan

1. `local-stores.ts` (new) walks each function in the order of evaluation and notes for each read which stores it can find, and which tests that
   value has passed (`typeof`, tags of #9627, `=== undefined`, truth). It replaces `tag-tests.ts` and what `Place` and `if`, `?:`, `&&`, `switch`
   knew of tags. Loops go to a fixpoint; a `finally` and unknown jumps forget; a function that runs later finds only names with one store.
2. `conditions.ts` is the one place that says what a condition asks, for these tests and for the decisions of the audit.
3. `conversions.ts` tells apart what a built-in takes apart (`add`), what is only turned into a primitive (`addConverted`), and the operands of
   `+`, `<` and the like (`addAddends`). An object without own code for it, a symbol or elements is not expanded by the second.
4. `Object.defineProperty` converts its key only.
5. An operand of `+`, `<`, `<=`, `>`, `>=` can be a struct whose text is that of every object (`sealed-addends.ts`).

- **Correctness:** random programs with a few names under all kinds of control flow; each value has a type that the analysis states.
- **Quality:** one walk instead of a test in each kind of statement; no second description of conditions.

## Result

box2d: 61 structs, 5,045 accesses, as in the experiment by hand. ms CPU per run, before 210 without wasm-opt, now 155; 119 with wasm-opt O4
(V8 3.7 to 5.2). Minimum / median after wasm-opt O4, 60 samples in 5 processes, alternating, against 7655b5aab9: richards 76.1 / 77.3 and 76.6 / 77.8 µs,
deltablue 174 / 181 and 170 / 177 µs, raytrace 662 / 681 and 663 / 692 µs, splay 1.42 / 2.04 and 1.33 / 2.00 ms, crypto 4.31 / 4.40 and
4.44 / 4.51 ms. navier-stokes and the interpreter keep their bytes. The parser of #9627 stays at 5.7 / 5.9 ms.

### Checks

- `tests/issue-9646-names-by-definition.test.ts`: 20 cases, 160 of them random programs in four. About 2,600 more random programs
  (`tests/helpers/random-store-program.ts`, 800,000 expressions) had no value of another type. The first run found one fault: `!c && (c = {})`
  applied the test of the old value to the new one.
- 14 other files of tests of the analysis and the structs: 727 cases.

### Refactored

`tag-tests.ts`, the tags in `Place` and four ways to walk code under a condition are gone. The check that a program stores nothing under a symbol was
there three times and is `hasNoSymbols` now.

### Also fixed

The checker answers another symbol for a function with `F.prototype = {}` once it knows the type of `F`. Whoever kept the first one
missed all stores. `source-index.ts` asks for the type first.

### Left out

- Truth of `(c = value)` for the new value.
- Functions inside a function that runs once still count as closures, so box2d has one direct call among 1,868.
