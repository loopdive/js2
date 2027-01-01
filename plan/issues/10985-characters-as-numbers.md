---
id: 10985
title: "A text of at most one character is a number in fields, parameters and comparisons"
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [9045, 9698, 10779, 10940, 10975]
layer-budget-allow-middle:
  count: 340
  reason: "2027-01-01: a new form of a value, with its encoding, its reads and its place in the flow analysis. What it replaces is shared with texts that are not proven, so nothing of it can go"
layer-budget-allow-built-ins:
  count: 14
  reason: "2027-01-01: the text of one unit becomes an operation of its own; the table of shared characters behind it exists"
---

# #10985 — Characters as numbers

## Problem

JavaScript has no type for one character. `text[i]`, `text.charAt(i)` and `text.substring(i, i + 1)` give a text, and a scanner keeps
it in a field and compares it with texts of one character. Each read looked up or made a string object, and each comparison called a
function that compares two strings.

json of "Are We Fast Yet" keeps `this.current = this.input.substring(this.index, this.index + 1)` and asks it some 20 questions for
each character. The same program rewritten by hand with character codes takes 35 ms instead of 69 in Node 25 (V8: 23 instead of 47;
2027-01-01, everything before this issue together).

## Implementation Plan

- The flow analysis gets one more type, `character`: a text of at most one code unit. It stands next to `string` as `int32` stands
  next to `number`. It comes from the texts of the program with at most one unit, `text[i]`, `charAt`, `at`, `String.fromCharCode`
  with one code, iteration, and from `slice`, `substr` and `substring` where the call spells that they cut one unit
  (`src/ir/analysis/object-flow/characters.ts`: the end is the start plus 1, and the start is a number that no getter changes).
  Where a program puts an index on `String.prototype`, the read gives what stands there too.
- A slot, a parameter or a result of that type holds an i32 (`CharacterStorage` in `sealed-shapes.ts`): 0 for the empty text, else one
  more than the unit, and a negative number for null and undefined. So equality is one comparison, and the order of two texts is the
  order of their numbers.
- `src/ir/classes/sealed-characters.ts` knows the encoding and nothing else does: content of a text, text of a content, equality,
  order, truth, absence. `sealed-values.ts` converts at the borders of the slots, as it does for the other forms.
- The text is made only where a use needs one (`builder.deferValue`), by one new operation, `js.object.text-of-unit`, which uses the
  table of shared characters of #10779.
- `src/ir/classes/unit-reads.ts` reads the unit without making the text for the three common spellings, and answers
  `character.charCodeAt(0)`.
- `===`, `<`, `switch` and conditions ask the known form first. There is no pattern of a scanner anywhere.
- Code quality: `ABSENCES` and `canBe` (`sealed-layouts.ts`) replace six spellings of "null or both"; the branches on null and
  undefined are written once (`unlessAbsent`), the notes of values are a module of their own (`value-notes.ts`), the truth of a known
  value is asked in one place (`knownTruth`), known equality and its opposite too (`knownEquality`, `isInequalityOperator`), and
  `signatureOf` replaces a repeated test of the kind of a signature.
- Done when json gains what the rewritten program gains, every way of making and using a character gives what V8 gives on both
  backends, and no other program gets slower.

## Result

"Are We Fast Yet", built as the CLI does, in Node 25, 2027-01-01, best of six runs in turn, on top of #10771, #10808, #10941, #10943,
#10944, #10959 and #10975 (main does not prove these classes yet):

| | ms before | after | V8 |
| --- | --- | --- | --- |
| json | 82 | 34 | 45 |

The other seven programs are the same within the noise of the machine.
