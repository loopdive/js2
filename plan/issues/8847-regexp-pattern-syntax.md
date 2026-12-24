---
id: 8847
title: "Prepared path: newer RegExp pattern syntax (repeated names, identifier names, match indices, v flag, escape)"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: RegExp pattern syntax
goal: spec-completeness
assignee: "ttraenkler/claude-es-new-regexp-patterns"
loc-budget-allow:
  # #8847 (+13). RegExp.escape is one row of the realm catalog: its name, its id, its member list and its selector.
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8847 -- Prepared path: newer RegExp pattern syntax

## Problem

Two compilers turn a pattern into the bytecode of the in-module RegExp VM: `src/regexp-compiler/` for a literal, and
its Wasm port `src/runtime/wasmgc/values/regexp-pattern-compiler/` for `new RegExp(text)`. The syntax newer than
ES2018 is where they refuse or where test262 finds them wrong.

## Measurement

Census of 2026-12-23 on main 6e143a4f4e (`scripts/ir-census/prepared-census.mts --harness real`, standalone, IR path),
721 test262 files: every RegExp pattern directory except `property-escapes/generated`.

| directory | pass before | what stops the rest |
| --- | --- | --- |
| `RegExp/escape` | 0/20 | `RegExp.escape` is not a member of the realm's constructor |
| `RegExp/named-groups` | 18/36 | a repeated name (12), escaped or non-ASCII names at run time (4), other lanes (2) |
| `RegExp/match-indices` | 1/14 | the `d` flag's `indices` is not built |
| `RegExp/regexp-modifiers` | 60/62 | `\b` under `u` and `i` |
| `RegExp/prototype/unicodeSets` | 6/9 | `new RegExp(text, "v")` |
| `RegExp/unicodeSets/generated` | 114/114 | |
| `RegExp/lookBehind`, `dotall`, `CharacterClassEscapes`, `syntax/valid` | 41/41 | |

Of the 469 files of `property-escapes/generated`, a random 30 all pass (since #8328).

A differential fuzz of the literal's compiler against node also found wrong answers in ES3 syntax: `(?:(a)|b){2}`
kept a capture of the iteration before, `(?:|a){0,2}` accepted an empty optional iteration, and `a{0,3}?` tried its
optional iterations in the wrong order.

## Implementation Plan

1. **Repeated names** (§22.2.1.1). At most one group of a name takes part in a match. Each repeated name gets an
   *alias*: a capture past the numbered groups, in the first scratch slots, that every group of that name writes beside
   its own. `groups.name`, `$<name>` and `\k<name>` read the alias, so no match result, replacement or VM body changes,
   and the bytecode of a pattern without a repeated name is what it was. Two groups of one name that might both take
   part are an early error. Rejected: a list of groups per name in the name table, which every reader would scan.
2. **Names** at run time are kept as decoded code units, tested as identifiers with the General_Category spans the
   run-time compiler links already, plus the few code points UAX #31 adds. No new table.
3. **Iterations** (§22.2.2.3.1): both compilers clear a body's captures at each iteration but the first, reject an
   empty optional iteration, and let every exit of a run of optional iterations go to its end.
4. **`\b`** under `u` and `i` is built from the lookarounds the VM has, over the class of `\w`; `\b` elsewhere keeps
   its instruction.
5. **Match indices** (§22.2.7.7): a module of its own beside the exec result, linked only where a literal has `d` or
   the program compiles patterns at run time.
6. **`v` at run time**: nested classes, `&&`, `--` as interval arithmetic in a module of its own.
7. **`RegExp.escape`** (§22.2.5.1) as a realm static in a module of its own.

The direct backend (`src/codegen`, frozen) keeps refusing a repeated name: its match results read a name by its group
number.

**Unicode version.** Unchanged: literal classes are enumerated by the host's RegExp at compile time and the run-time
compiler's General_Category spans come from the host too. The identifier code points outside those categories are
constants, and a test compares the whole set with the host's `ID_Start` and `ID_Continue`.

Acceptance: `tests/issue-8847.test.ts` agrees with node for both compilers; no file of a random ES5/ES2015 sample or of
the RegExp directories loses its pass; a program without RegExp keeps its bytes.

## Result

Census of 2026-12-23, the same 721 files on this branch over the same main (6e143a4f4e):

| directory | before | after | what stops the rest |
| --- | --- | --- | --- |
| `RegExp/escape` | 0/20 | 18/20 | another realm; `toString` called through a value |
| `RegExp/named-groups` | 18/36 | 30/36 | `assert.compareIterator`, `replaceAll` through a value (2); a subclass (2); a closure's capture (2) |
| `RegExp/match-indices` | 1/14 | 12/14 | `String.prototype.match` where the program may override `Symbol.match` |
| `RegExp/regexp-modifiers` | 60/62 | 62/62 | |
| `RegExp/prototype/unicodeSets` | 6/9 | 8/9 | another realm |
| `staging/built-ins/RegExp` | 0/4 | 4/4 | |
| all 721 (357 negative tests skipped) | 281 | 330 | 20 files need `eval` |

No file lost its pass: 150 random ES5/ES2015 files 130 before and after, 150 random files of the other RegExp
directories 146 and 147, 30 of `property-escapes/generated` 30 and 30.

Bytes: the 805 proving programs, and programs with a literal of older syntax, are identical. A program that compiles
patterns at run time grows by about 4 KB (105,988 to 109,364): the `v` class parser, the names and the indices. The
category table is linked once, for `\p` and for names (`gcSpans`).

Refused by name ("RegExp pattern outside the run-time compiler"), at run time only: `\p` of Script,
Script_Extensions and the other binary properties, any `\p` under `i`, `\q{…}` and the properties of strings, a
backreference under `u` with `i`, the folding of a non-ASCII class, repeats over 1000.

The branch holds main 029d99cb34 (merge a6d211f793), which writes the runtime in neutral object operations (#8417). On
it the 721 files, the 150 of the other RegExp directories and the 30 of `property-escapes/generated` give the same
numbers as above; the ES5/ES2015 sample has 132, two more from main. The syntax of the plan also runs on linear memory.

Follow-up: link the tables of those properties only where the program's text holds `p{`.

## Review

A fresh reader's findings on fc2322a7b8, and what became of them. The tests are in `tests/issue-8847.test.ts`; the four
that name a behaviour fail without the change to `src/`.

| finding | answer |
| --- | --- |
| Among several static patterns for one `new RegExp`, a repeated name is a compile error where main leaves it to the run-time compiler | The predicates of `src/codegen/regexp-standalone.ts` ask for the numbered build it then makes (`numberedRegExpPairEngineCompiles`). |
| `new RegExp("\\b?", "ui")` is accepted | The run-time compiler's `\b` keeps its node kind under `u` and `i`; the lookarounds are its child, so every check of an assertion holds for it. |
| The IR selector claims `/(?<x>a)\|(?<x>b)/.test("b")` and the direct backend then refuses it | The selector and the resolvers of the IR units inside the direct backend ask `numberedRegExpPairCompiles`. The Prepared path keeps `staticRegExpPairEngineCompiles`. |
| `holdsRegExpExec` and `NO_EXEC_RESULT` are dead | Partly. `String.prototype.match` reaches its guard in a program that iterates a string but does not hold RegExp; its text named the indices and now names that. The rest went with the merge of the RegExp method stack (below). |
| `buildsMatchIndices` and `indexedWords \|\| literals.hasIndices` derive one fact twice | The realm passes `buildsMatchIndices` to the exec body; `hasIndices` is gone. No behaviour changes: programs with a `d` literal keep their bytes. |

Found while fixing the first: with a static pattern and dynamic flags, `"ab".replace(new RegExp("(?<x>a)|(?<x>b)", f),
"[$<x>]")` of the direct backend read the alias past its captures and trapped. The names of a pattern come from the
numbered build there too, so it answers what main answers (`[$<x>]b`, where node has `[a]b`).

The TypeScript parser has the second finding's gap as well, but reads only patterns the host's parser accepted.

After the review, on main 97aa160093 (2026-12-23): the 114 files of `escape`, `match-indices`, `named-groups` and
`prototype/unicodeSets` give 74 passes, file by file what they gave before it (the rest are negative tests, skipped, and
the rows above). A program that compiles patterns at run time grows by 69 bytes (116,370 to 116,439).

## After the RegExp method stack

The branch holds main 6967dfb9ac (2026-12-24), with `matchAll`, `compile`, `replaceAll`, @@split and @@replace of the
RegExp method stack.

- **They read what this issue builds.** `matchAll` answers matches with indices, `replaceAll` and a compiled RegExp read
  a repeated name by its alias, `split` and `compile` take the `v` flag. The realm has indices for every run-time `d`
  flag, so `compile`'s abort for them is gone. `tests/issue-8847.test.ts` holds such rows against node.
- **The exec-result guards are gone** (planned as #8874, whose file never reached main; that id is retired unused).
  `holdsRegExpExec` asked what `holdsFamily(program, "regexp")` asks, and the arms of @@match, @@search, @@replace,
  @@split and the function replacement could not be reached. `match`, `search` and `matchAll` keep the named abort for a
  program whose member reads do not name them (`var { match } = s`). A literal key (`s["match"]("b")`) named them all
  along but did not hold the RegExp family; it does now and agrees with node.
- **A defect of main, fixed here:** a program that reads a RegExp's flags for a method whose every match is refused
  (`"a,b".split(r, { valueOf })` with `r.compile`) failed to compile with "missing RegExp RangeError", because the
  matcher's step-budget error was reserved only for a match. `tests/issue-8423.test.ts` was red on main for it.

Census of 2026-12-24, Node 25, against a clean main ef4490b73e (no compiler change between it and 6967dfb9ac); no file
lost its pass:

| files (negative tests not counted) | main | here |
| --- | --- | --- |
| `escape`, `match-indices`, `named-groups`, `prototype/unicodeSets`, with staging and annexB (85) | 29 | 78 |
| `RegExp/prototype`, `annexB/built-ins/RegExp`, `String.prototype.matchAll` and `replaceAll` (590) | 543 | 548 |
| the ES5/ES2015 sample (139) | 133 | 133 |

The 805 proving programs keep their bytes.
