---
id: 10168
title: "One character of a text: `text[i] === \"*\"` without a look for properties and without a call"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [8194, 8863, 9133, 9569, 9900]
assignee: "ttraenkler/npm-speed"
---

# One character of a text

## Problem

Parsers ask `text[i] === "*"` for each character. In is-glob, whose calls are 5 to 13 times as slow as in Node (2026-12-27,
25.9), these reads and comparisons take about half of the time:

- The version of the shared computed read for texts (9569) still asks whether the text is an ordinary object
  (`js.object.is-ordinary-carrier`) and looks for an own property of an object (`js.object.try-read-own-data`), with a
  box for the index. Both only answer for objects.
- `value === "*"` tests the length and then calls the string equality, which tests identity, lengths, hashes and forms
  before it loops over one code unit.

## Implementation Plan

- `foldKindTest` (`src/ir/program/dynamic-value-chains.ts`): where a value is proven to be a number, a boolean, a
  string, `undefined` or `null`, the first question is answered by false, the second by null. The second is so, too,
  where the key is proven to be no string. What tests the answers is folded by the passes that are there.
- `literal-string-equality.ts`: a literal of one code unit gets a helper that compares this unit where the value is a
  text in one array. Any other value goes the way of a longer literal. The equality of two values that are known to be
  strings uses the helper as well.
- **Quality criterion:** the helpers of the three shapes of a literal (empty, one unit, text) share one builder. No
  package and no name of a method is asked for.

## Result (2026-12-27, Node 25.9, main f4ef8f86d against the change)

ns per call, texts of 8 and 14 characters:

| Loop | main | change | Node |
| --- | --- | --- | --- |
| `text.charAt(i)` against two literals | 145 | 49 | 29 |
| `switch (text.charAt(i))` with three cases | 171 | 63 | 34 |
| `text[i]` against two literals, `text` of unknown type | 441 | 372 | 27 |

Sample calls of 25 npm packages, both builds in one process: is-glob is 1.10 to 1.23 times faster. The code of 18
packages changes; the other 56 calls stay within the noise, which is 6 % (files with the same bytes differ as much).
All 25 files together keep their size (11,004,037 and 11,004,181 bytes).

A loop over a text of unknown type still counts in f64, which is most of what is left there.
