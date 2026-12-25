---
id: 9355
title: "The slow spot report says what to write instead"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
language_feature: tooling
goal: performance
depends_on: [9184]
---

# #9355 The slow spot report says what to write instead

## Problem

`pnpm run annotate:ir --slow <file>` (#9184) names the places that decide at run time and why the compiler could not
avoid it. It does not say what the author can do about them.

## Implementation Plan

- `SlowSpot.fix` in `src/ir/text/slow-spots.ts`, printed on a line of its own under the place.
- The entry of a work in `WORK` holds the fix where the work decides it; where a box is taken, the cause does.
- `ValueNames.origin` answers the parameter beside the reason, so that no text is parsed. Only a parameter that the
  function never changes gets a fix of its work: a variable can be replaced by the loop around the place.
- A fix is suggested only where making it takes the place off the report. The tests prove that for each of them: they
  compile a program, find the place and its fix, compile the program with the fix made, and find the place gone.

Acceptance: every fix has such a test; a place without a proven fix shows none; the emitted Wasm is not touched.

## Result

Six fixes: convert parameters with `Number()` before `+`, arithmetic or an ordering, read a property once before a loop,
call a known function by its name, keep a local variable for numbers only, return a number on every path.

`Number()` leaves a test of the value's type, which the report still lists. It is the cheaper work, measured 2026-12-25
on this branch (Node 24, 4 cores, 2,000,000 passes, best of 7): `a + b` 51 ns, `Number(a) + Number(b)` 17 ns;
`a < b` 24 ns, with `Number()` 21 ns.

Tried and left out, because the place stays with main of 2026-12-25: objects of one form or instances of a class for a
property lookup, `Map` for a computed key, `Object.keys` for `for`-`in`, storing `undefined` for `delete`, arrays of one
kind for an element of a parameter, numbers only for a variable of the module. The open work on sealed classes (#9150)
should make the first one true.

A review with fresh context found advice that was wrong for a loop walking a linked list, and advice without effect for
module variables, changed parameters and exported functions. All of these now show no fix, and tests hold them.

**2026-12-25 ([#9476](9476-performance-report.md)):** `annotate:ir --slow` is now `js2wasm explain <file>`, and every compile
writes the same findings as `<name>.performance.json`.
