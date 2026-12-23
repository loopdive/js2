---
id: 8847
title: "Prepared path: newer RegExp pattern syntax (repeated names, identifier names, match indices, v flag, escape)"
status: in-progress
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: RegExp pattern syntax
goal: spec-completeness
assignee: "ttraenkler/claude-es-new-regexp-patterns"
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
