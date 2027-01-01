---
id: 10937
title: "A loop counts in integers also where its list may be a text"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
horizon: s
complexity: S
feasibility: easy
task_type: performance
area: ir
goal: performance
sprint: current
related: [9313, 10028, 10747]
assignee: "loopdive/claude-tsc"
layer-budget-allow-middle:
  count: 11
  reason: "2027-01-01: the length of a text in the question of #10028, which three passes ask now instead of one, and the end of a character behind its test"
---

# A loop counts in integers also where its list may be a text

## Problem

#10747 made the counter of `for (let i = 0; i < a.length; i++) f(a[i])` an integer for lists of unknown kind. In tsc 5.9.3 it is still an
f64 in `some`, `every` and `find` (machine code of the native program, 2027-01-01). tsc writes properties whose names and receivers
nobody knows while compiling. In such a program `a` can be a text, and `a[i]` then reads a character by the same index. That read had
two things which count as another use of the index, so that the counter stayed an f64:

- `i + 1`, the end of the character, was computed in front of the test that `i` is an index.
- The test compares `i` with the length of a text. Only the lengths of vectors counted as below 2^31.

## Implementation Plan

- `string-own-properties.ts`: the end is computed where the index is known to be one.
- `slot-tests.ts`: one question `isLength` for vectors and texts. `index-conversions.ts`, what a test says about a slot, and the
  comparison in i64 of `convert-indexes.ts` all ask it, where two of them knew vectors alone.
- Acceptance: the loops of #10747 behind such writes count an i64, same answers as Node. No new analysis, no second test for texts.

## Result

A loop of `some` in a native program with such writes, clang 18, three runs each (2027-01-01, beside another build): 5.0 ns per element
before, 3.8 ns after, 2.6 ns in Node 25.9.
