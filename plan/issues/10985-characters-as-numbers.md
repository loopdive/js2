---
id: 10985
title: "A text of at most one character is a number in fields, parameters and comparisons"
status: in-progress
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
  count: 355
  reason: "2027-01-01: a new form of a value, with its encoding, its reads and its place in the flow analysis. What it replaces is shared with texts that are not proven, so nothing of it can go"
layer-budget-allow-built-ins:
  count: 15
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
  with one code, and from `slice`, `substr` and `substring` where the call spells that they cut one unit
  (`src/ir/analysis/object-flow/characters.ts`: the end is the start plus 1, and the start is a number without a fraction that no
  getter changes). `for (c of text)` gives code points, which can have two units, and stays a text. Where a program puts an index on
  `String.prototype`, the read gives what stands there too.
- For that, `whole` in the flow becomes a proof: a number without a fraction, NaN or infinite. It was one already but for powers
  (`2 ** -1`), which now give a `number`. That it is an int32 stays a guess.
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
- Code quality: what a value can be besides its type is asked with `canBe`, "always a number" and "always a text" with `isOnlyNumber`
  and `isOnlyText` (`sealed-layouts.ts`), where nine places spelled it. The notes of values are a module of their own
  (`value-notes.ts`), the truth of a known value is asked in one place (`knownTruth`), known equality and its opposite too
  (`knownEquality`, `isInequalityOperator`), `signatureOf` replaces a repeated test of the kind of a signature, and the forms that
  several results can share are siblings (`commonContent`, `commonText`, `commonNumber`).
- Done when json gains what the rewritten program gains, every way of making and using a character gives what V8 gives on both
  backends, and no other program gets slower.

## Result

"Are We Fast Yet", built as the CLI does, in Node 25, 2027-01-01, best of six runs in turn, on top of #10771, #10808, #10941, #10943,
#10944, #10959 and #10975 (main does not prove these classes yet):

| | ms before | after | V8 |
| --- | --- | --- | --- |
| json | 82 | 34 | 45 |

The other seven programs are the same within the noise of the machine. The 69 ms above and the 82 here are the same build at two
times of the day, on a shared machine: compare within a row only.

## Review

A review with fresh context compared ten programs with Node and found three wrong answers, which are fixed and have tests
("misleading calls"):

- `text.substring(at, at + 1)` cuts two units where `at` lies just below a whole number (`1 - 2 ** -53`), because the sum is rounded.
  The place must be a number without a fraction now.
- Further arguments (`text.charAt(0, f())`) did not run.
- A bound method can have more arguments than its call spells (`{ slice: slice.bind(text, 1) }`).

It also found that the name of an accessor (`get a`) counted as one character. Of its points on quality, one is not taken: the order of
characters is asked by both lowerings of `<` and not through a function like `knownEquality`, because no other known form has an order.

## Left before a PR (handed over on 2027-01-01)

The branch `claude/characters` stands on all branches named under Result, merged by hand; it goes on main once they have landed.

1. A second reviewer looked for more general rules (the project's rule of 2027-01-01). Three of the findings belong before the PR:
   - `fromContent` should note the content and the storage of a value once, and one table by kind of storage should answer: is it
     absent, is it true, is it equal, which is less, what is its empty content. These answers are spread over `sealed-values.ts` and
     `sealed-characters.ts` now. `knownTruth` has no arm for numbers, and `keepDynamic` in `sealed-locals.ts` keeps only references.
   - One `joinTypes` beside `FieldType` instead of the two in `sealed-results.ts` and `sealed-families.ts`.
   - `isNext` should go through `withoutOffset` of `index-bounds/linear.ts`. One table should say for `slice`, `substr`, `substring`,
     `charAt` and `at` which place they read; `built-ins/strings.ts` and `unit-reads.ts` each have their own.
2. About 100 of 284 older test files that touch the analysis have run. Red and not yet compared with main: 10024 (only its exit), 10215
   (1), 10383 (1), 10597 (2), 8944-object-flow-in-compiler (2), 9083-helper-prototypes (7), 9479-integers-carried-in-loops (1).
3. The source gates (`bash scripts/hooks/quality-ratchets.sh BASE --all`) and the PR text.
