---
id: 8373
title: "Prepared IR path: a program that names Temporal gets the library"
status: done
completed: 2026-12-23
assignee: ttraenkler/session-g
created: 2026-12-21
updated: 2026-12-23
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: temporal
goal: ir-full-coverage
sprint: current
# 2026-12-23: three lines each. The drivers hand the library's sources over (one spread, one call, two imports);
# everything they call lives in src/ir/realm-library/ and src/compiler/realm-library-supply.ts.
loc-budget-allow:
  - src/compiler.ts
  - src/ir/prepared-program/program-source.ts
related: [8341, 8557, 8594, 8625, 8647, 8664, 8710, 8718]
---

# #8373 — A program that names `Temporal` gets the library

## Problem

The Temporal library is written in JavaScript (`src/stdlib/temporal/`, #8557 to #8647). A program gets it today only
when somebody joins its text in front of the program by hand. That puts the library's names into the program's scope:
a test that declares `plainRelativeTo` does not compile (#8594).

## Implementation Plan

### The decision

**The library is an ES module of its own that startup runs first. It adds its properties to the global object itself.**
The program knows one fact: the global object may have a property of that name. The mechanism for that exists: a name
that only an assignment creates (`implicit` in `src/ir/realm/script-var-properties.ts`, #7372).

An image (#8664) has the same shape. `runIrProgramDriver(input, options, library)` calls the library's `__library_init`
before the program's own start. The two forms differ in where the module comes from and in nothing else.

This replaces the link step of #8341 ("joined into the consumer's own source"). The modules of the library are still
joined with each other into one text.

### Measured with a prototype

2026-12-23, main `89bbfe8c0e` with 26 changed lines (not committed), library of #8647 (`b30f37b3b2`, 158 KB of text).

| Question | Answer |
|---|---|
| Does the library run as a second source? | yes: no aborting body, 18.8 s to compile, 729 KB, start 32 ms |
| The same joined by hand | 17.4 to 21.2 s, 706 KB, start 11 ms |
| 58 test262 files, nine types and `toTemporalInstant`, none with `temporalHelpers.js`, in the test262 runner | without the library 4 of 58; with it 50 of the 52 that ran before my time limit stopped the run. Median 23.6 s to compile, three at a time |
| The two that fail | `Temporal/prop-desc` lists the global object's keys (#8718); `epochMilliseconds/basic` applies a numeric operator to a BigInt (#7526) |
| Files of `built-ins/Temporal` without the helper file | 3,126 of 4,603 |
| `P`, `slots` in both the program and the library | no collision |
| `Temporal` through an alias (`g.Temporal`) and a computed key | found |
| `delete`, assignment, `let Temporal`, `typeof` after `delete`, not enumerable | right |
| `var Temporal` in the program | wrong: the declaration takes effect before the library's definition, which then throws |
| A library's name read in the program (`typeof mk`) | wrong: refused as "not in scope" instead of `undefined` |

### 1. When a program gets the library

A program gets it when its own code **names** one of the library's keys:

- an identifier `Temporal` that resolves to no declaration of the program, or to a Script's `var`
- a property's name (`x.Temporal`, `d.toTemporalInstant`), as the key of an element access or of a destructuring too
- a string literal that is exactly the name of a global, where the code holds the global object as a value
  (`var g = this; "Temporal" in g`, `verify(this, "Temporal")`). Without that, a label "Temporal" does not count. The
  scan of #8679 sees only a literal beside the global object, which misses the alias
- a string literal that is exactly a member key (`"toTemporalInstant"`): no other data spells it

Comments do not count: 39 lines of `language/` say "Temporal Dead Zone". A program with its own `class`, `let` or
`import` of the name does not get the library by its identifier.

**A key that nobody knows does not pull the library in.** It would add 700 KB and 18 s to each program with
`globalThis[k]`. Such a program sees a realm without the library: `globalThis["Tem" + "poral"]` answers `undefined`, as
every program does today. That answer is wrong, and only the image makes the right one cheap. (#8341 planned to pull it in when the global object
escapes. With an image that costs little time, and the rule can change in one place, `demand.ts`.)

**Cost for every other program: zero bytes.** Accepted by comparing binaries, not by argument.

### 2. How the exports become properties

The library's last module defines them at its start with the descriptor of the specification: `Temporal` on the global
object (writable, configurable, not enumerable). Its `@@toStringTag`, the constructors and
`Date.prototype.toTemporalInstant` are defined by the library already.

| Program | Result |
|---|---|
| `let` / `const` / `class Temporal` | shadows it; `globalThis.Temporal` stays |
| `var Temporal;` | declares nothing new, the value stays the library's (CreateGlobalVarBinding with an existing property). The `var` is backed by the property the library created, so the Script does not declare it a second time |
| `var Temporal` in a block, a loop head or a pattern; a block's `function Temporal() {}` | refused by name: the realm has no shared storage for these forms yet |
| `var Temporal` in a Module | the module's own binding; the property stays |
| `function Temporal() {}` | replaces the property; the library is not asked for by that name. A program that needs it for a member is refused by name |
| `delete globalThis.Temporal` | ordinary, the property is configurable; a read afterwards is a ReferenceError |
| `Object.getOwnPropertyNames(globalThis)` | stops today for every program. With #8718 the list comes from the object and holds `Temporal` once |

Library internals are module bindings, so no program can name them. Two gaps to close:

- The question "does anything bind this name globally" must not count the top-level names of a module.
- `Function.prototype.toString` stops today for every source function. Where main gives it a text, a function of a
  library answers `NATIVE_FUNCTION_SOURCE`. This is a line in that change, not in this one.

### 3. One seam for where the library comes from

```ts
// src/ir/realm-library/demand.ts: what a library adds. Nothing about its form.
interface RealmLibrary { readonly name: string; readonly globals: readonly string[]; readonly members: readonly string[] }
// src/compiler/realm-library-supply.ts: where it comes from.
type RealmLibrarySupply = { readonly kind: "source"; readonly text: string };   // #8374 adds { kind: "image"; prefix }
```

- `demand.ts` answers which libraries the program names.
- The compiler asks the supply for each. Only this place reads `kind`: a source becomes one more module of the program,
  an image becomes the driver's third argument.
- The front end gets `realmLibraries` (their names) and, for a source, the module.

**A library is analysed as a program of its own.** Rules such as "is `Math` still the built-in" or "the Script is the
program's only source" ask over all sources today. They ask over the *part* a node belongs to: the program's sources or
the library's. Without that split the two supplies would answer differently, because a program on an image does not see
the library's source. It is also what the specification wants: a program that overwrites `Math.floor` does not change
Temporal.

**Without a supply** the program compiles as it does today. The library's text is not part of the compiler bundle.

### 4. The test262 runner

A worker reads the library once and holds it: the joined text now, the image later. Each file asks through the seam; the
runner has no rule about Temporal of its own.

4,603 files at 20 s are about 25 CPU hours, and the limit for a file is 30 s. So the runner has a supply **only where a
run asks for it** (`TEST262_REALM_LIBRARIES=temporal`) until the image exists. The queue and the daily run do not
change. The image then becomes the default.

### Target structure

| Module | Content |
|---|---|
| `src/ir/realm-library/demand.ts` | what a library adds; which libraries a program names |
| `src/ir/realm-library/program-parts.ts` | the parts of a program: its own sources, each library's |
| `src/compiler/realm-library-supply.ts` | the supply |

Reused: the leaf-module rules (`isLeafModule`), `resolvedDependencies` for the start order, the created names of
`script-var-properties.ts`, and the way literal `Function` texts join as sources.

Removed: the condition that keeps a module's string `const` out of the dynamic slot (`module-bindings.ts`; standalone
cannot store it otherwise, so such a program is refused today), `sourceFileBySourceId.size === 1` as the test for "no
other source can read this class", and `Temporal` in `STANDALONE_ABSENT_GLOBAL_NAMES` where a library is supplied.

### Order

1. The mechanism on main, tested with a small library in `tests/`, because `src/stdlib/temporal/` is not on main yet.
2. The registry's row for Temporal and the runner's supply, when #8647 is on main. Until then the runs below take the
   library from that branch.

### Acceptance criteria

1. The table in point 2 holds as tests, against node with the same small library.
2. A program that names nothing of a library has the same bytes as on main (a set of programs from the tests).
3. About 40 test262 files of the nine types without the helper file, in the runner: at least the 50 of 52 above, on the
   same list.
4. ES5, and the ES2015 files the change can reach: nothing lost.
5. Code quality: `kind` of a supply is read in one place. No file name is compared to find the library. No function
   asks over the wrong part: each caller names the part.

## Result of step 2 (2026-12-23)

The mechanism is built as planned. The library of the runs is #8647's (`b30f37b3b2`), supplied by a local patch of the
runner that is not in the change.

| Question | Answer |
|---|---|
| The 58 test262 files of the prototype's list, official runner, IR path, workers with 2 GB (`ZonedDateTime/prototype/toJSON/basic` runs out of 1 GB) | 56 pass, again after the review's fixes (4 without the library) |
| The two others | `epochMilliseconds/basic` and `toTemporalInstant/this-value-valid-date` stop at a negated BigInt literal. PR 8408 (#8349) brings that operator; both files pass on a tree that contains it (Session K, 2026-12-23) |
| `Temporal/prop-desc` | passes now; it did not in the prototype, on an older main |
| Median compile time, three at a time | 20.5 s |
| 140 random test262 files that name no library key, main `0e2c8699` with #8769 | 94 binaries identical to main, 46 the same refusal |
| 2,273 test262 files (all module, eval and global code; `globalThis` or `Function(…)`; a sample of the rest), run by the reviewer on 2026-12-23: head `2e2eadd59b` against main `4abe773296` with #8769 | 639 pass, 638 before, none lost. Gained: `language/module-code/instn-named-id-name.js` |
| `var Temporal`, `typeof <library's name>` | right |
| The program writes `Math.floor`, `WeakMap.prototype.set`, `Array.prototype.push`, or puts a setter on `Object.prototype` | the library answers unchanged |

**A limit found:** the TypeScript checker has one global scope. A Script that declares a global the library reads
(`var Math = ...`) would make the library read the program's variable. Such a program is refused by name
(`libraryConflict`). With an image the question does not arise. No test262 file does it: #8647's library reads
12 globals (`Object`, `Date`, `BigInt`, …), and none of the 6,643 files that mention `Temporal` or `toTemporalInstant`
declares one of them at its top level (counted from the syntax trees, 2026-12-23).

**Left for step 3** (needs #8647 on main): the registry's row for Temporal, the runner's
`TEST262_REALM_LIBRARIES=temporal`. A program of several files gets no library yet.

## Review (2026-12-23)

A fresh-context review ran some 100 small programs against node and found six groups of wrong answers. All are fixed or
refused by name, each with a test:

- The library ran as sloppy code in a Script run. It is strict now.
- `var Temporal` as a loop head, in a pattern or in a block had a second storage. Refused by name.
- A Module's own `var Temporal` was tied to the property. It is not any more.
- An alias of the global object, a destructuring key or an escaped name in a `Function` text did not bring the library in.
- `function Temporal() {}` switched off the members too (`toTemporalInstant`).
- `Temporal.k = v` at the top level did not compile.
- A literal `eval` stopped once the library was in the program.

A second review (Session K, 109 programs with a library against node, 29 and 805 without one against main) found one
wrong answer and some gaps:

- Fixed: with a `Function("…")` text in the program, `var Temporal` in a block, a loop head or a pattern was compiled
  instead of refused, with a second storage. The check looked at the text's source instead of the entry.
- Fixed: a key that stands in the code as the name of an object literal's property (`for (k in { Temporal: 1 })
  globalThis[k]`) did not bring the library in.
- A limit: `Object.getOwnPropertyNames(Date.prototype)` alone does not bring the library in, so the list lacks
  `toTemporalInstant`.
- A limit: after `eval("…"); var Temporal;` in a Script, a read of `Temporal` is "not in scope": a compile error at the
  top level, an abort at run time in a function.
- A limit: a key that is only a function's name (`globalThis[f.name]`) does not bring the library in.
- A change for programs without a library: a Module's `var x` is no longer read through `globalThis.x`. Main answered the
  variable's value, which is wrong; the read stopped, and answers node's `undefined` since the merge with #8718.

## Merge with #8739 (2026-12-23)

#8739 gave main one count of the Scripts the realm starts with. This change had its own rule for the same question ("one
source describes the global object"), which could not tell a library from a second Script and so was laxer than main for
a program without one. Both are now `globalObjectOwner` (`src/ir/program/startup.ts`): the only source of the program's
own that binds the realm. The inventory names a library's source `realm-library`, so the check of the prepared program
exempts a library and nothing else.

## Merge with the queue train (2026-12-23)

Main split `programDynamicContracts` (#8606); the questions per part moved with it to `source-program-facts.ts`, and
`perPart` to `program-parts.ts`. #7672's repeated globals (`var Math;`) are looked for in the program's own sources.
They bind nothing for any reader, so each part is asked with them. They and a library's names stay two inputs of the
Script's variables: such a `var` leaves the realm's constant, a library's global is a property the Script writes. Only
the list of keys the Script creates treats them alike. 41 test262 files that name no library key give the same bytes (26)
or refusal (15) as `e9ab658788`.

## Merge with main `6e143a4f4e` (2026-12-23)

#8214's proof for a `with` store in a literal `eval` counts the program's own sources (`literalDynamicCodeSiteRefusal`):
a library beside them made it refuse. #8403 collects no block function's name as a created property any more, so nothing
has to be taken out again; a library's names stay in. Fixed on the way, wrong before the merge too: a Script with a
block function (`{ function f() {} }`) beside a library stopped the compiler, which numbered the function's homes in the
library's source.

## Merge with main `d2e797edd0` (2026-12-23)

#8718 made the global object's names a table. A library's global has no entry there: the library defines it, so the
storage answers, before the Script runs and after a `delete`. The library's own startup plan says that code reads keys
the storage lacks. A Script's `var` of the name binds nothing, as #7672's `var Math;` does not (`repeatsGlobal`), so the
binding kind `created` and the weaker check of the prepared program are gone. Where no script variable is a property
(an `eval` and a `Function` text together), such a `var` is refused by name.

## Merge with main `fb4884f5f5` (2026-12-23)

#8433 plans the calls of the built-in conversions (`Number(v)`, `String(v)`) once for the program instead of once per
unit. The plan asks the realm's facts, which answer per part already, so it replaces the question this change put to
each part here.

## Found on the way

- A function that returns a top-level string `const` stopped on main: #8769, which this change builds on.
- `Object.defineProperty(globalThis, "x", …)` at the top level is refused on main: "globalThis is not in scope".
