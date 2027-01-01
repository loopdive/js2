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
  count: 62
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
- One rule says which code runs once (`single-runs.ts`): one call runs the function, the call runs nothing else, and it runs
  once itself. `Contexts.isOnlyOne` and `names-of-one-run.ts` both ask it. Before, each knew the function that is called
  where it is written, and the flow knew the module of a bundler in addition.
- Done when the program above has the same structs as at the top of a file, and programs that use such a name too early, in
  a loop, in `eval` or after an exception answer as in the JS engine.

## Result

Time in ms, best of three runs, 2027-01-01, on `claude/commonjs-modules` (fdaa58aa6c):

| Program | Before | Now |
| --- | --: | --: |
| `storage` of "Are We Fast Yet", classes as declarations | 906 | 219 |
| the same with its own class `Set` in the function of the file | 912 | 241 |
| `p = p.add(one)` 1e7 times, in a function that also has loops of its own | 128 | 16 |

Tests: `tests/issue-10808-lexical-names-of-one-run.test.ts` names the structs and the globals of five programs, runs a
bundle on both backends, and runs 35 programs in a strict function, a sloppy one and a module of a bundler, each with the
names that get a global.

A name that a function declaration uses has no global where something could call that function before the declaration.
The analysis takes every function of the body as called as soon as one of them, or a class, is handed to other code.

#9912 stays. With this change the eight programs of "Are We Fast Yet" are as fast without it, but a program that gets no
structs is not (Acorn wrapped, with a clock that the analysis does not know: 44 ms opened, 66 ms wrapped), because names
have their globals only together with structs.

## Review

A reviewer without the author's context ran about 190 programs, 2027-01-01. Two faults, both fixed and in the tests:

1. `for (n of list)` and `for (n in object)` before `let n` ran did not throw: the walk kept no record of what the head of
   a loop replaces. Every store is recorded now.
2. A class statement in a block whose field uses the class's name, as in `{ class A { id = A.next++; static next = 5; } }`,
   did not compile. The code of its fields was said to close over nothing although the name had no global.

Quality: a `let` without a value gets a global too. The rule "inside the class, but in no part that defines it" was there
three times and is `runsAfterDefinition` in `class-syntax.ts` now. The store into a global is a function of its own
(`initializeLexical`), so the class path no longer asks twice. One type `LexicalDeclaration` instead of two, a redundant
test and a stale comment are gone. Eight of the first 30 test programs could not fail, because nothing in them had a global:
the test program now has a class with a struct, and each row names its globals.

A second reviewer read the change for its generality (2027-01-01, the project's rule of that day) and found that "this code
runs once" was written for two spellings, `(() => { … })()` and the module of a bundler. It is one rule now, so a class also
has a struct in `const main = () => { … }; main();`, in a declared function, in a method and in a function that a helper
calls. `tests/issue-10808-code-that-runs-once.test.ts` has 13 such spellings, seven of which had no struct before, and 25
programs in which the code runs again or only looks as if it ran once. Letting a function with several calls pass makes six
of them fail.
