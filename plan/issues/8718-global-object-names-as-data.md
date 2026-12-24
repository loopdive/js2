---
id: 8718
title: "The names a script puts on the global object are data, not code of the kernel"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: m
feasibility: hard
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
parent: 7354
related: [7672, 8045, 8143, 8414]
---

# The global object's names as data

## Problem

A script's `var x` and its functions are properties of the global object. The compiler wrote these names into the bodies of the realm's
kernel: `findOwn`, `deleteOwn`, `has`, `has-own`, the realm's `initialize` and the for-in compared a key with each name in turn, or defined
each name in turn. So these bodies differed from program to program, and a program on a compiled library (issue 8710) is refused with
`image holds another body of …`.

Measured on 2026-12-23 on the branch of issue 8710: 16 of 110 test262 files, 3 bodies in most of them, 11 or 12 in a file with
`propertyHelper.js`. Nearly every Temporal test about a property's descriptor includes that file.

The kernel had three lists of the program's names (`scriptProperties`, `createdProperties`, `globalEnumeration.declared`) and one of the
realm's own (`globalEnumeration.hidden`), each with its own validation and its own loop over inlined comparisons.

## Implementation Plan

First version by Session I, written on 2026-12-23 from reading the code. Corrected on the same day from measurements on main 36388b7e14;
the coordinator approved the three changes marked with *.

**One table.** The kernel has one global, `global-keys`. It holds a vector: for each name the program declares, in creation order, the name and
its state, in parts of 4,096 names, since V8 refuses an array literal of more than 10,000 operands. The bodies walk the vector; no name is in them.

| State | Example | The kernel |
|---|---|---|
| stored | `var x` that something reads through `this` | the realm's start defines it in a loop; the storage answers |
| declared | `function f() {}`, a `var` nothing reads that way | present and enumerable, although the storage lacks it |
| undetermined | a name of a file that could be a Script or a Module | aborts, as before |
| the realm's | `parseInt`, where the storage lacks it | present, not enumerable |

- *The table is complete in every program that holds the global object, there is no "null" for the difficult ones. The plan had a null
  table where the program is not one Script or names one of the realm's globals. A Module contributes no name: its `var` is no
  property. `var escape` leaves the realm's property as it is; `function parseInt() {}` makes it enumerable, so it is in the table.
- *One function of the kernel, `globalKeyState(key)`, answers what is known of a key without the storage: the state in the table, else 0. It
  replaces three inlined copies. After the declared names the table holds the realm's about 75 globals that the storage lacks. A program none of
  whose code can look for a key the storage lacks holds one entry without a name instead, "undetermined" for every other key: the realm's
  names cost about 5.6 KB (37,353 → 43,056 and 25,047 → 30,634 bytes in two small programs). So the function has the same text in every
  program, and what differs is data. (First it had two bodies, one of them the constant "undetermined"; changed at the coordinator's request.)
- *In a module of its own the table is the initial value of its global, a constant expression. On a library, the program's start
  function stores the value of the same expression before the library's start runs. That half belongs to issue 8710's branch, since
  main has no program on a library yet; the global is mutable for it, in every module.
- `createdProperties` and `createdKeyMiss` go away: a created name is not in the table, not one of the realm's and not stored, so it is an own miss
  like any unknown name. A program that creates a name counts as one that can look for a key the storage lacks.

| Module | Change |
|---|---|
| `src/ir/realm/declared-global-keys.ts` (new) | The names and states of one startup source; pure |
| `src/ir/program/startup.ts`, `modules/module-init-plan.ts`, `program/validation.ts` | `globalKeys` and `readsUnstoredGlobalKey` instead of three fields |
| `src/ir/program/native-realm-requirements.ts` | One field `globalKeys` instead of three |
| `src/runtime/wasmgc/values/global-key-bodies.ts` (new) | The table, the walks over it, `globalKeyState` |
| `builtin-function-property-bodies.ts`, `builtin-function-prototype-bodies.ts`, `own-key-walk-bodies.ts`, `realm-family-bodies.ts`, `source-object-bodies.ts` | Walk the table or ask `globalKeyState`; `createdKeyMiss`, `unstoredGlobalKey`, `enumeratedGlobal` are deleted |
| `src/ir/realm/early-global-var-read.ts` (new, after the review) | Finds a read of `var escape` and the like before the variable holds a value |
| `src/backend/wasmgc/resources/native-builtin-function*.ts` | Reserve and fill the global and the function; one validation instead of three |

The compiler's direct access to a script variable stays as it is. Reused: the argument vector and its loop (`argumentVectorEach`,
`buildArgumentVector`), which the for-in and the callers of built-ins have.

### Acceptance

- The kernel's bodies are the same in two programs with other names, and another number of them. (Test.)
- No regression in ES5 and ES2015 files that use the global object, a for-in or `propertyHelper.js`, and none in the time of computed access to the
  global object.
- `var`, function, `delete`, for-in and `Object.getOwnPropertyDescriptor(this, …)` each have a test.
- Code quality: one mechanism for these names. `scriptProperties`, `createdProperties` and `globalEnumeration` are gone from kernel and plan.
- On the branch of issue 8710: the 16 files reach the seal on a library with no differing body.

## Result

All figures of 2026-12-23; "before" is main 9e88baec57, "after" the same commit with this change, unless a line says otherwise.

**The bodies.** In two programs with other global names and another number of them, none of the kernel's functions differs (test); before, six did. On
the branch of issue 8710 (2211f78701, this change merged into a scratch copy, a small library, 60 test262 files): 54 reach the end and the only
thing in them that differs from the library is the initial value of the table, 5 are refused at compile time as on main, and one is a script
that TypeScript rejects. The start function that stores the program's table is part of issue 8710.

A library that itself has a top-level `var` works too: four programs on
`var keep = [Object.prototype.toString]; keep[0].call({}); var text = "" + {} + [1];`, the text on which every program failed with "another body of
`initialize`", differ from it in the table only.

**Programs that aborted and answer now** (each compared with Node):

| Program | Before |
|---|---|
| `function parseInt() {…}`, a created name and a computed key | abort `unmodelled:%GlobalObject%` |
| `foo = 1; ("no" + "pe") in this` | the same |
| `var escape; for (var k in this) …` | the same |
| A Module: `var x = 1; for (var k in globalThis) …; export {};` | the same |

**A wrong answer that is gone.** In a Module, `var x = 1; if ("x" in globalThis) throw "x"; export {};` threw: the kernel took a Module's `var`
for a property of the global object.

**Size** in bytes; before: main 83115f319d, after: 1727813d66, which contains main 5e2d1d8225:

| Program | Before | After |
|---|---|---|
| `assert.js`, `sta.js`, `propertyHelper.js` and one `verifyProperty` | 290,311 | 281,616 |
| 5,200 vars, a for-in and a computed key | 655,971 | 274,605 |
| `var x = 1; this.x` | 25,047 | 25,521 |
| a constructor and a prototype method | 37,353 | 37,841 |
| `n = 0` without a declaration | 45,486 | 49,779 |

The last one grows since the program now holds the realm's names, to tell an unknown name from one of them.

### After the review (2026-12-23, on main cf59dd59bb)

**A `var` of a built-in's name.** `var parseInt; for (var k in this); typeof parseInt` stopped at the for-in before. With the table the for-in
is right, and the program went on to a wrong answer: this path gives a script's `var` a home of its own, which is `undefined`, where the
declaration leaves the realm's `parseInt` in place. The fault is older (`var parseInt; typeof parseInt` alone read `undefined` on main too).

- The right answer is not written twice: issue 7672 (PR 8678, on main) gives such a `var` no home, so the name stays the realm's. It covers a `var`
  without a value that nothing writes, and `varsOfRealmGlobals` leaves those out (`repeated`); the others are issue 8729.
- Here a read of such a `var` that may run before the program has stored a value in it is refused by name, in every program. In a function the
  refusal is the function's: a program that never calls it runs (the test262 runner's own `evalScript` reads `eval`), one that calls it ends there.
  A `var` nobody reads, and a read after a store that always runs, work as before.
- Each part of a statement or expression that may not run is looked at on its own, so a store in one branch says nothing about the branch beside it
  (found by the second look of the review: `if (t) escape = 1; else typeof escape`, the same with `?:`, `case`, `try` and in a function).
- The check knows only the order of the source, so it also refuses programs that answered rightly before: a read in a declared function
  (`var escape = 5; function f() { return escape; }`, a call of `f` ends the program), a read after a store in a called function
  (`function f() { escape = 1; } f(); escape`) and after a store in a loop's body (`do escape = 1; while (false)`), a `try` or a labelled statement. In
  the review's 95 programs these were 11, while 39 it refuses answer wrongly on main. #8729 ends that.
- No test262 file is lost: of the 37,819 script files with a `var` or a `for` none has an early read, neither at the top level nor in a declared function
  (544 more do not parse; the files alone, without the harness), and the 28 files that declare such a `var` have the verdicts they had on main
  83115f319d (18 pass; run before the second look).
- A loop over a literal that spells an element or a key stores a value: `for (escape of [1])`, `for (escape in { a: 1 })`. One of issue 7672's rows,
  `var parseFloat; parseFloat++`, is refused now: the update reads the built-in, so main's `NaN` was right only because `undefined + 1` is `NaN` too.
- The two refusals by the name of such a `var`, that of PR 8678 and this one, are one function (`varOfRealmGlobalRefusal`).

**A Module** counted its own `var` among the keys of the global object: `var x = 1; globalThis.x` stopped. It is `undefined` now.

**One text of `globalKeyState`.** Before the review a program that looks for no key the storage lacks had a second body of this function, a
constant. The table says that now, so a compiled library's copy fits every program and only the table differs (see "One table" above). What is
left for issue 8710's side: the program's start function stores the program's table before the library's start runs, the check of the library leaves the
initial value of this global out, and a program on a library always gives the realm's names.

**Time.** `k in q` on an ordinary object was slower in a program that uses the global object: each step along the prototypes compared the object with
the global object by SameValue, the comparison for all values. That comparison now runs only on objects with the mark of an incomplete built-in, and
`in` compares references. 2 million tests, CPU ms, smallest and median of two rounds of 8:

| Program | Before (main) | With the table | Now |
|---|---|---|---|
| `this.zz = 1`, then `k in q` | 470 / 494, 472 / 483 | 591 / 689, 578 / 622 | 489 / 521, 475 / 486 |
| `"q" in this`, then `k in q` | 667 / 735 | 691 / 758 | 561 / 697 |

Computed access to the global object itself, in a script with `propertyHelper.js`'s names, smallest of 2 rounds of 7, ms (main 83115f319d / now): a key that
is there 174 / 97, a key that is not there 1,231 / 1,132, `k in o` 112 / 58, `hasOwnProperty` 116 / 89.
