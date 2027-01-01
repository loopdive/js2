---
id: 10808
title: "Structs: classes, `let` and `const` in a function that runs once"
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [9912, 10754, 10771]
layer-budget-allow-middle:
  count: 57
  reason: "2027-01-01: whether a use of a name can come before its declaration is a new question; the walk of the stores that a use finds answers it"
---

# #10808 — Classes, `let` and `const` in a function that runs once

## Problem

`names-of-one-run.ts` gives the `var`s and functions of a function that runs once a global each, so code that uses them
closes over nothing and can have a body for direct calls. A `let`, a `const` or a class statement of such a function had
none, because a use can come before its declaration and has to throw then. So the classes of

```js
(() => { class Set { … } class Runner { run() { return new Set(); } } … })();
```

had no structs. Most programs of that form did not show it: #9912 opens a file that is one function into code at the top.
It leaves one that declares a name such as `Set`, `Map` or `Node` as it is, since the name would be a global's then. An own
class named `Set`, even an unused one, took the structs from all classes of the program (`storage` of "Are We Fast Yet": 877 ms
with it, 269 ms with another name, V8 138 ms).

## Implementation Plan

- `object-flow/first-store.ts` has the walk that tells which stores a use of a variable can find (`stores-found.ts`).
  `isOnlyUsedBehind` asks it about a `let`, `const` or class: none of the uses, also those that only store, may find the
  start of the function. The walk learns the two stores that it did not know: a class statement and a name in a pattern.
- `KnownTypes.runsFirst` answers that for names that only code which spells them can use.
- `names-of-one-run.ts` takes such declarations where they are statements of the body itself. Nothing tests them, so
  `isInitialized` is true for them (`sealed-facts.ts`).
- `entry-lexical-cells.ts` makes no cell for a name with a global and stores the first value there;
  `lowerClassDeclaration` does the same for the class.
- Done when the program above has the same structs as at the top of a file, and programs that use such a name too early, in
  a loop, in `eval` or after an exception answer as in the JS engine.

## Result

Time in ms, best of three runs, 2027-01-01, on `claude/commonjs-modules` (fdaa58aa6c):

| Program | Before | Now |
| --- | --: | --: |
| `storage` of "Are We Fast Yet", classes as declarations | 906 | 219 |
| the same with its own class `Set` in the function of the file | 912 | 241 |
| `p = p.add(one)` 1e7 times, in a function that also has loops of its own | 128 | 16 |

Tests: `tests/issue-10808-lexical-names-of-one-run.test.ts` names the structs and the globals of five programs and a
bundle, and runs 30 programs in a strict function, a sloppy one and a module of a bundler.

#9912 stays. With this change the eight programs of "Are We Fast Yet" are as fast without it, but a program that gets no
structs is not (Acorn wrapped, with a clock that the analysis does not know: 44 ms opened, 66 ms wrapped), because names
have their globals only together with structs.
