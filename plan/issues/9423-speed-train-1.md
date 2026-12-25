---
id: 9423
title: "Land six speed PRs together (function store, unfolded recursion, property reads, typed arrays, numbers across modules)"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [9313]
related: [9188, 9376, 9381, 9367, 9058, 9328, 9364, 9334, 9270]
---

# #9423: speed train 1

## Problem

Six finished speed PRs conflict with main or with each other, or wait for one another. This branch merges their heads unchanged,
on top of PR 9256, and resolves the conflicts once.

## Implementation Plan

One merge commit per PR: 9071, 9233, 9242, 9246, 9133, 9226. Fixes that only the combination needs come after them, in one commit.
Acceptance: the changed tests of every PR pass, the speed guard shows no loss, a test262 sample is unchanged.

## Conflicts and how they were resolved

- **9071 / 9233 with #9313** (`program-middleend-ir.ts`): main's new passes (`convertIndexes`, `joinsInSlots`, `checkProofs`) move
  into the stages of `function-passes.ts`. `withoutBoxes` lives there, once.
- **9242** (same file): `unfoldRecursion` asks for the recursion of the whole program, so it is no stage. The last stage is split
  into `afterInlining` and `finished` around it.
- **9246** (`compiler-boundaries.json`): main's folder rules cover the new files, so no rows.
- **9133** (`native-realm-buffers.ts`): both sides' new members (`chain`, `numberElements`) and dependencies (`storage`, `arrays`).
- **9226** (`proven-types.ts`): main's `isScript` option and the PR's proven results.

## What only the combination, or a check of a PR on its own, showed

- **9242**: a second level copied a call whose allocation site the first level had retired, so a function that adds up a string by
  recursion stopped the compiler. The sites are retired after the last level.
- **9133** (#9328) made Acorn 7 % slower: `record-construction.ts` no longer recognized `new Node(…)`, because the result now passes
  through a temporary. It accepts that temporary; `canMoveConstruction` already proves that nothing else reads it. The mutation
  test `issue-8084-guarded-record-construction` was red on the PR and now checks the new form.
- **9226**: the snapshot of `issue-8838-annotated-ir`, which stopped the PR in the queue.
- Outdated expectations: the number of stages in `issue-9188`, the size of an unfolded `fib` in `issue-9270`, the locals of
  `__construct_other` in `issue-9328`, and `sourceMap: true` in `test262-prepared-entry` (red on main, which supports it).
- **9226** erases the type declarations of a TypeScript module, but `export default D;` of an interface `D` stayed and read a
  name that nothing declares (8 rows of `issue-8828`, red on the PR). `erasedModuleSyntax` now drops it, as tsc does.

## Trains that land in front, merged in

- **Web 1 (#9421)**: one test each in `test262-prepared-entry.test.ts`; both stay.
- **Eval 1 (#9422)**: `receivesGlobalObject` with the literal functions beside this branch's `receivesObject`; `holdsScalar` stays;
  `addGlobals` takes the block functions' `var`s. `scriptVarProperties` lost a helper and is below the size limit.
- **Built-ins 1 (#9419)** with eval 1: `globalPropertyStorage` replaces `updatedScriptProperty`, which did the same.
  `ordinaryCreate` keeps the one test for an ordinary prototype (#9328), and its other arm links a proxy as #9419 does. The held
  globals count a member of a script's `this` (#9422) and a member that `globalThis` itself is asked for (#9345).
- **Texts and JSON (#9434)**, which holds the web, eval and small PRs: its own answers to the same conflicts are taken.
  The Acorn lines of `benchmark-refresh.yml` and their row in `benchmark-lifecycle.test.ts` (#9235) go into a pull request of
  their own, because the queue's app may not enqueue a pull request that changes a workflow.
