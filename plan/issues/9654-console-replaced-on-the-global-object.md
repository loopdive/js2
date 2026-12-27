---
id: 9654
title: "A program that replaces console on the global object no longer aborts"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [8551, 8679, 8762, 7709, 9596]
---

# #9654: A program that replaces console on the global object no longer aborts

## Problem

Redux tests its `warning` with and without a console: `Object.defineProperty(global, "console", { value: {} })`. On the
IR path the compiled program aborts at that call (main 78d0fbc507, `unmodelled:%GlobalObject%`), as it does for
`Object.getOwnPropertyDescriptor(globalThis, "console")` and `globalThis.console = …`. A built-in that the source names
beside the global object is stored there (#8679, #8762), `console` was the one that never was. A read by a computed name
must not hold it, because it would bring the whole console into the program (#8551), and one list served both cases.

## Implementation Plan

- `builtin-prototype-keys.ts`: `HELD_GLOBALS` has every built-in the realm holds, `GLOBALS_HELD_UNSTORED` those that a
  read holds though nothing stores them by name: all but `console`.
- `source-plain-objects.ts`: the callers of built-ins get what the global object stores, as the realm does in
  `native-realm-requirements.ts`, so that the two agree on the console.
- Code quality: `GLOBAL_NAME_PROPERTIES` listed the same rows a second time and is made from `HELD_GLOBALS` now.
- Acceptance: `tests/issue-9654.test.ts`; the programs of `scripts/prepared-byte-identity.mts` stay byte-identical.

## Result

Two of the three tests that Redux still failed. The third runs code with Node's `vm`, which js2 does not have.

Left: `globalThis.console.warn("x")` in a program that never replaces the console still aborts, as on main. A member read
of `globalThis` stores nothing (#9345), and holding the console for each one makes a program that only tests for a method
grow from 19 KB to 459 KB.
