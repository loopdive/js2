---
id: 9545
title: "Prepared path: `RegExp.$1`, `RegExp.input` and the other legacy statics answer the last match"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
es_edition: ES2026
goal: ir-full-coverage
sprint: current
related: [8150, 8873, 9215, 9390]
---

# #9545 — The legacy statics of RegExp

## Problem

`RegExp.$1` … `$9`, `input` (`$_`), `lastMatch` (`$&`), `lastParen` (`$+`), `leftContext` and `rightContext` exist on
the realm's %RegExp%, but a read ends the program: "unmodelled". Old programs read them after a `test`, and
`harness/testIntl.js` reads or guards all of them, so 175 files of `test/intl402` stop there, besides the 24 of
`test/annexB/built-ins/RegExp/legacy-accessors`.

## Implementation Plan

Specification: the proposal "Legacy RegExp features" (stage 3), which the test262 files follow.

- **What is stored.** One record per realm: the matcher, the subject and the place where the search began. The parts are
  not cut out at the match but at the read, by running the search again. So a match costs four stores, whatever the
  number of groups, and only in a program that holds an accessor.
- **One table of names** in `src/runtime/contracts/realm-regexp-legacy.ts` says which part each name answers. The
  catalog, the accessors and the lowering read it; the list in `native-realm-catalog.ts` goes.
- **Where a match is recorded:** in the shared search of exec, test, replace, match and matchAll, and in split, which
  searches by itself. The two copies of the call to the search (`regexp-test-body.ts`, `realm-string-split.ts`) become
  `regExpSearchCall` in `regexp-shared-instrs.ts`.
- **Accessors** in `src/backend/wasmgc/resources/native-realm-regexp-legacy.ts` with the bodies of
  `src/runtime/wasmgc/values/regexp-legacy-bodies.ts`: a receiver other than %RegExp% is a TypeError.
- **`RegExp.input = value`** stores a String until the next match. ToString can call the program, so the setters run in
  its caller of built-ins, as `program-accessors.ts` already has it for other setters
  (`src/ir/program/regexp-legacy-statics.ts`).
- **Who holds the accessors:** `input` is a common name. A program that cannot reach %RegExp% itself (it has literals
  only, no `RegExp`, no `constructor`, no computed key) holds none and records nothing.

Acceptance criteria: the 24 files pass; the `testIntl.js` files pass this point; programs without these names keep their
bytes; no second search and no second table of names.

## Result

- test262 on the Prepared path, 2026-12-25: 23 of the 24 accessor files pass, and
  all 87 sampled files of RegExp's and String's matching methods. The last one,
  `index/this-cross-realm-constructor.js`, computes a name on the RegExp of another realm.
  With PR 9381's libraries, 18 sampled files of `test/intl402` that use `testIntl.js` or its guard pass this point; two of them
  stop later on at `toLocaleString`.
- A name the program computes (`RegExp["$" + i]`, its descriptor, a member of a class that extends RegExp) holds all of
  the accessors. A computed name on another alias of RegExp still ends the program with a clear reason.
- Open: js2's own library code matches with the same matcher, so `new URL(…)` between a match and a read of `RegExp.$1`
  changes the answer. In an engine whose URL is native it does not.
- The 805 programs of `scripts/prepared-byte-identity.mts` keep the bytes they have on the merged main.
- Size against that main: a program with RegExp literals only that reads some `.input` shrinks by 1.2 KB (the accessors
  are gone); with `new RegExp(…)` it grows by 421 bytes (113,425 to 113,846).
- Speed with `.input` spelled (medians of 7, two runs each on main and here): 1,000,000 `test` 81 to 101 ms and 90 to
  100 ms; 300,000 `exec` 67 to 70 ms and 57 to 69 ms; 200,000 `split` 44 to 54 ms and 44 to 57 ms. No difference
  beyond the noise.
- Where V8 leaves the proposal, the proposal is followed: another receiver than %RegExp% is a TypeError, and the parts
  have no setter.
- Simplified: one table of names instead of two; the call of the matcher exists once; main's rung that ended the program
  at `RegExp.$1` (#9215) is gone; `reserveKernelRegExp` moved out of `native-realm.ts` into `native-realm-regexps.ts`.

Tests: `tests/issue-9545-regexp-legacy-statics.test.ts`.
