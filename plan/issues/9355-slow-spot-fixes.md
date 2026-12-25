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
- `ValueNames.origin` answers the name and whether it is a parameter beside the reason, so that no text is parsed.
- A fix is suggested only where making it takes the place off the report. The tests prove that for each of them: they
  compile a program, find the place and its fix, compile the program with the fix made, and find the place gone.

Acceptance: every fix has such a test; a place without a proven fix shows none; the emitted Wasm is not touched.

## Result

Seven fixes: convert a parameter with `Number()`, store only numbers in a variable (two forms), read a property once
before a loop, call a known function by its name, return numbers only.

Tried and left out, because the place stays with main of 2026-12-25: objects of one form or instances of a class for a
property lookup, `Map` for a computed key, `Object.keys` for `for`-`in`, storing `undefined` for `delete`, arrays of one
kind for an element of a parameter. The open work on sealed classes (#9150) should make the first one true.
