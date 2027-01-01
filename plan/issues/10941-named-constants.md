---
id: 10941
title: "A name that holds null or a boolean is as good as the literal"
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [9508, 10719, 10771, 10808]
layer-budget-allow-middle:
  count: 46
  reason: "2027-01-01: null and booleans are new answers of the same question, and a test against a name has to ask the flow for the name's value"
---

# #10941 — Names for null, true and false

## Problem

`const NO_TASK = null` names the end of a list, `const DEBUG = false` takes code out of a program. #9508 reads a name that
holds one number all the time as that number. For null and booleans the program reads a variable of any kind, and a test
against the name tells nothing: behind `if (task !== NO_TASK)` the fields of `task` are still read as of a value that may be
null. Richards of "Are We Fast Yet" has four such names in its inner loop.

## Implementation Plan

- `src/ir/classes/constant-reads.ts` answers for null and booleans too (`Constant`), and emits what it answers
  (`emitConstant`). `from-ast.ts` asks one question, `constant(node, builder)`, for a name and for a property, and its own arm
  for the literal `null` uses the same emitter. An arm for `null` behind it that could not be reached goes.
- `src/ir/analysis/object-flow/tested-values.ts`: a test against a name whose only value is spelled as null or undefined tells
  about the other side what the literal tells. It asks the flow for the values that it has found for the name, as the name is
  undefined before its statement. Where the flow finds more than that one value the test tells nothing.
- `Evaluation.onlyValue` moves from `known-types.ts`, where a copy of the question lived.
- Found on the way, same function: a key such as `o[flag]` with `flag` true or false was compared with the texts "true" and
  "false" and matched none. `namesOf` (`general-uses.ts`) leaves such an access to the general code where there are several
  keys.
- Code quality: no second way to emit a constant, no longer functions in `from-ast.ts`.
- Done when the named and the spelled value compile to the same number of instructions, and names that only look like
  constants answer as in the JS engine.

## Result

`tests/issue-10941-constants.test.ts` (34 rows). "Are We Fast Yet", second of two runs in Node 25, best of three, 2027-01-01,
on #10771 and #10808 (without them the bundles have no structs, and the names count for nothing):

| program | before | after | V8 |
| --- | --- | --- | --- |
| richards | 255 ms | 155 ms | 109 to 128 ms |
| cd, deltablue, havlak, json, storage | 258, 76, 533, 149, 205 | 256, 78, 552, 150, 210 | 84, 50, 149, 64, 102 |
