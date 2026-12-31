---
id: 10727
title: "A large program's superseded syntax trees stay in memory until the end of the compile"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [9994, 10027, 10704, 10722]
---

# Hold one syntax tree of a large program

## Problem

webpack's compile now reaches the making of the module and ends there for lack of memory (2026-12-31, commit 3161c32ca0,
42 minutes, 9.8 GB). In the sampled live heap of that moment 2.35 GB belong to syntax trees and the symbols of their
names. A heap snapshot of a small package with the same traits (an exported function that prints an object,
`Function("return this")`) shows four trees of the same source:

| Tree | Made for | Held by |
|---|---|---|
| 1 | the check before the compile (`prepareForIr`) | `undefine`, a closure that shares its scope with the analysis |
| 2 | the program as given | the library plan, for a try without the console library |
| 3 | with the console library | the try without the text of the `Function` call |
| 4 | with that text | the compile itself |

#9994 and #10027 set out to let the first ones go; these holders were left.

## Implementation Plan

- `src/test262/kept-analysis.ts`: `KeptAnalysis` has the analysis of a graph for a later try. `release()` drops that of
  a large program (`isLargeProgram`, 250,000 characters, as in #10704) before another graph is analyzed; who asks again
  gets a new analysis. A small program keeps it, since a second analysis would cost more than the memory.
- `test262-prepared-entry.ts`: the library plan, the tries with dynamic-code texts and the fallback of the written forms
  hold a `KeptAnalysis` instead of a tree. V8 keeps what a frame has seen until it returns, so functions of their own
  read the tree where the caller goes on to compile. The diagnostics of the program without texts are reported once
  instead of once per try.
- `edited-text.ts`: `locateIn(forms)` makes the function that finds the user's place of a row. It replaces three equal
  closures in `compile.ts`, one of which kept the first tree.

Acceptance: one tree is alive when the module of a large program is made; output, order of tries and errors are the same.
Code quality: one class for the three holders, no copy of the retry logic.

## Results

The snapshot of the small package, made large by a comment, has one tree instead of four at `emission-started`. When a
try fails, the next one starts with two (caches keep the last program), before it was up to four.

The fresh-context review found that a program on a compiled library kept the tree twice and that the retry of the
written forms read its tree in the frame that compiles; both are fixed. Left: where compiled libraries are on offer and
the program names `Intl`, the supply of `Intl` still holds the first tree (`intlLibrary` closes over the checker).

`tests/issue-9994-release-checked-source.test.ts` had one red row on main (the list of realm libraries is empty, not
absent, since a command can bring some); it now expects what the code does.
