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
  count: 31
  reason: "2027-01-01: null and booleans are new answers of the same question, and a test against a name has to ask the flow for the name's value"
---

# #10941 — Names for null, true and false

## Problem

`const NO_TASK = null` names the end of a list, `const DEBUG = false` takes code out of a program. #9508 reads a name that
holds one number all the time as that number. For null and booleans the program reads a variable of any kind, and a test
against the name tells nothing: behind `if (task !== NO_TASK)` the fields of `task` are still read as of a value that may be
null. Richards of "Are We Fast Yet" has four such names in its inner loop.

## Implementation Plan

- `src/ir/classes/constant-reads.ts` answers for null and booleans too (`Constant`). `from-ast.ts` asks one question,
  `constant(node, builder)`, for a name and for a property.
- `emitConstant` beside the other constants of the lowering (`src/ir/objects/boxed-constants.ts`) makes the value. The literal
  `null` on the dynamic carrier and the constant members of a namespace use it as well. An arm for `null` in `from-ast.ts` that
  could not be reached goes.
- `src/ir/analysis/object-flow/tested-values.ts`: a test against anything in which the flow has found nothing but null or
  undefined tells about the other side what the literal tells. So it asks for the value, not for how the source spells it:
  the same for the literal, a name, a name for another name, a property and a call. Where the flow finds more, the test
  tells nothing.
- Found on the way, same function: a key such as `o[flag]` with `flag` true or false was compared with the texts "true" and
  "false" and matched none. `namesOf` (`general-uses.ts`) leaves an access with several keys to the general code unless its
  key is always a text.
- Not included: a test against a static field of a class tells nothing, as the flow does not know yet that the field is
  there before any read. Its reads are the constant.
- Code quality: one emitter for constants in `from-ast.ts`, and no longer functions there.
- Done when the named and the spelled value compile to the same number of instructions, and names that only look like
  constants answer as in the JS engine.

## Result

`tests/issue-10941-constants.test.ts` (39 rows). "Are We Fast Yet", second of two runs in Node 25, best of three, 2027-01-01,
on #10771 and #10808 (without them the bundles have no structs, and the names count for nothing):

| program | before | after | V8 |
| --- | --- | --- | --- |
| richards | 255 ms | 155 ms | 109 to 128 ms |
| cd, deltablue, havlak, json, storage | 258, 76, 533, 149, 205 | 256, 78, 552, 150, 210 | 84, 50, 149, 64, 102 |

## Review

A reviewer without the author's context ran 9 long programs (339 lines), about 95 small ones on both backends, 5 of several
modules and 440 random ones against Node and found no regression. Two programs that it found fail on main as well: a
parameter that `var` declares again beside a function that writes `arguments[0]` traps, and a function with two conditions on
a property that is always undefined does not compile.

Its findings on quality are in: the emitter moved out of the analysis, the last second way to emit such a number is gone, a
test reads the spelled value once and only asks the flow again, and the table of the tests says itself which names are
expected to be as good as the literal.

A second reviewer read the change for its generality (2027-01-01, the project's rule of that day). Two places asked how the
source spells something, where the flow already knows the value: a test against a name whose only initializer is spelled as
null, and a list of four texts that values spell which are no texts. Both ask the flow now.
