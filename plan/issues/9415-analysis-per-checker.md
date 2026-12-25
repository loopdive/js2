---
id: 9415
title: "An analysis keeps the symbols of an earlier program in an incremental compile"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-25
priority: critical
horizon: s
feasibility: easy
task_type: bugfix
area: ir
goal: correctness
related: [9101]
assignee: "ttraenkler/claude"
---

# An analysis keeps the symbols of an earlier program in an incremental compile

## Evidence

Since 25 December 2026, 09:12 UTC every run of Test262 on main has failed in the lane of the hybrid compiler: 6,452 of
the 8,987 ES5 files do not compile (run 51781353760), all with

> IR path failed for assert: ir/from-ast: assignment to non-slot binding "message" — mutation pre-pass should have
> detected it

A single file passes. The second file that the same process compiles fails, so each run fails other files. The first
merge that shows it is PR 8980 (`e84e5487e`, #9101); the merge before it passes.

That PR asks `namedSymbols` in `shared-bindings.ts` whether a parameter is written. Its answer is a set of symbols, kept
per node. An incremental compile reuses the nodes of the text that stayed the same, here those of the harness, but binds
them to new symbols. The set then holds the symbols of the earlier program, and the parameter counts as never written.

## Implementation Plan

**Target structure.** `src/shared/per-checker.ts` with one function, `perChecker(analyse)`: an answer per checker and
node. `namedSymbols` uses it.

**What it removes.** `binding-write-index.ts` and `oracle.ts` each had such a cache written out. They use the function
now.

**Acceptance criteria**

- Programs that begin with the same text compile one after the other, with the right result.
- Quality: one function keeps an answer per checker and node, for all three users.

## Result

- The new test fails on main in its second compile and passes with the change.
- Two of the files the alarm names, compiled in one worker with the settings of CI: `pass`, `compile_error` on main,
  `pass`, `pass` with the change.
- The other per-node caches in `src/ir/functions/` hold names and nodes, no symbols.

## Review

A review with fresh context found nothing wrong in the change. It found caches elsewhere that keep an answer about the
whole file per declaration. They are older than this bug and need their own change:

- `src/ir/analysis/loop-counter.ts` (`filledArrays`, `counters`, `known`): **wrong code, reproduced.** A program that
  assigns `Array.prototype.push` behaves as if it did not, when a program that begins with the same text was compiled
  before it in the same process.
- `module-binding-string.ts`, `module-binding-class-instance.ts`: an outdated answer was seen, no different output in 42
  programs.
- `dynamic-home-open-object.ts`, `ambient-intrinsics.ts`: the same shape by reading only.

`heterogeneous-module-bindings.ts` and `update-retyped-bindings.ts` keep answers per oracle, not per checker, with a
cache of the same form written out. They are not part of this change.
