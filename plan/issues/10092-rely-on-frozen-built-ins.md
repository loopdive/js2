---
id: 10092
title: "Rely on frozen built-ins, and keep the quick paths for objects behind them"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: npm-library-support
related: [8624, 9067, 9262, 9332, 9525, 9843]
---

# #10092: rely on frozen built-ins

## Problem

`freezeBuiltIns` (#9262) promises that no code changes a built-in. No optimization used that promise, and the option made
programs that work on objects up to 30 % slower.

Measured first, with a trial compiler that takes every built-in for unchanged (main 04ad1b555, 2026-12-27, Node 25.9):
of all that the compiler asks about built-ins, only the methods of strings matter for speed. The same assumption for
`Array.prototype`, for members of built-in objects and for the object flow changes the time of npm packages, Acorn and
Octane by about 1 % or less.

## Implementation Plan

- `src/ir/dynamic/source-dynamic-provenance.ts`: `s.charCodeAt(i)` is called directly where the program is known to leave
  `String.prototype` alone (#8624). With `freezeBuiltIns`, only the libraries of js2 itself are asked: they run before
  the freeze, and some replace methods (`toLocaleUpperCase` of the Intl library).
- `ordinary-object-descriptor-common.ts`: `PLAIN_MARKS`, the object flags that say nothing about which properties an
  object has. The quick paths of for-in, `Object.assign`, new properties of records and remembered reads refused a
  prototype with the marks of a frozen built-in, and took the general path for every object. A built-in whose table is
  not complete has a flag of its own (`BUILTIN_IDENTITY_ONLY_FLAG`), which they refuse as before.
- Code quality: the constant replaces `ALLOWED_MARKS`, the parameter `allowed` of the walk over the prototypes, and the
  special case for `freezesBuiltIns` in `ordinary-set-absent-chain.ts`.

Decided against:

- A proof per method by the names that a program writes. It proved many more programs, and a review found six programs
  that change a method without a name in sight, such as a copy with `Object.assign` or a hidden `defineProperty`.
- More kinds of number keys in the proof of #9843. It changed one of 14 packages.
- One flag test per call, with the general call kept as its fallback. main already compares the method it finds. In a
  trial on three packages the flag test kept about half of the gain of the direct call.

## Result

main b16cd780a against this change with `freezeBuiltIns`, 23 packages and 60 sample calls of the npm corpus,
2026-12-27, Node 25.9, two builds alternating in one process:

- Geometric mean of the packages 1.04 times as fast. Programs that walk over strings gain 1.1 to 1.4 times, most others
  stay within 3 %.
- Without the quick paths, the option made three calls 25 to 30 % slower. They are level with main now.
- One call of 11 ns takes 16 ns.
- Size: 0.9 % more on average, from 4 % less to 4 % more.

## Acceptance Criteria

- [x] `freezeBuiltIns` calls string methods directly in a program that writes under unknown names.
- [x] Methods that js2's own libraries replace keep the replacement.
- [x] A program that changes a string method by a hidden way still sees the change without the option.
- [x] Programs with frozen prototypes answer as JavaScript does, with and without the option.
