---
id: 10856
title: "The global performance with marks and measures, and its classes, in programs for Node"
status: done
completed: 2027-01-01
assignee: ttraenkler/node-thread
created: 2027-01-01
updated: 2027-01-01
priority: medium
horizon: s
feasibility: easy
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [9257, 10768, 10798]
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# The global performance with marks and measures, and its classes, in programs for Node

js2's own `performance` is a clock: `now` and `timeOrigin`. So `performance.mark("a")` ended a command with `TypeError`, and
`PerformanceObserver` with `ReferenceError`, though `node:perf_hooks` has both (Node's own file). Measured 2027-01-01 on main
1f04a92fd0 with a program that reads every global of Node 24: 20 of 129 were missing, seven of them these classes.

## Implementation Plan

- `src/shared/contracts/performance-names.ts`: the names of the classes, for the checker and the joiner of modules.
- `src/node-library/node-performance.ts`: the choice, in the shape of `node-console.ts` (#10768) and `node-web-streams.ts`
  (#10798). A program that only asks for the time keeps the small clock.
- `src/node-library/needed-globals.ts`: takes what the three choices share: what becomes of a global object
  (`needsObject`, from the console) and of a class (`needsClass`, from the streams).
- `bindings/messaging/clone.js`: `detail` of a mark is copied by js2's `structuredClone`, which only such programs then hold.

## Acceptance Criteria

- Marks, measures, observers and the classes answer as in Node, and the global is the object of `node:perf_hooks`.
- `performance.now()` alone brings nothing of Node's library into a program.

## Result

`tests/issue-10856-node-performance-global.test.ts` compares a compiled program with Node and checks the choice.

## Limits

- `typeof PerformanceObserver` alone answers `"undefined"`, as for the other classes of this kind.
- A program that imports `node:perf_hooks` gets Node's object for the global too.
