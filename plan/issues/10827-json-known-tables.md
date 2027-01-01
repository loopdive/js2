---
id: 10827
title: "JSON.stringify keeps what it learned of an object literal"
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
language_feature: objects, json
goal: performance
layer-budget-allow-built-ins:
  count: 400
  reason: "2027-01-01: the kept members of a table are new (json-known-tables.ts, 275 lines) and bring two thirds of the gain; the way that looks at each entry stays for objects with many or deleted members, where it is faster than V8"
related: [9239, 10772, 10799]
origin: "Left open by #10772 and #10799 (project lead: overtake V8)."
---

# #10827 — Object literals as JSON

## Problem

An object literal has an ordinary property table. For each object, `JSON.stringify` sorted the entries by their age, asked
for `toJSON`, quoted every name again and asked whether it is an index. 200 literals with three fields took 29 µs, V8 13;
with twelve fields 93 µs, V8 35.

Two costs fall on every text:

- its buffer started with 64 units and grew by copies, and the rest of it was thrown away;
- an engine builds the functions for values, arrays and objects into one, since each has one caller. So each number in a
  list cost a call that saves the locals of all of them.

## Implementation Plan

1. `json-known-tables.ts` (new): a literal at one place of a program gives tables that differ in their values alone. The
   writer keeps for such a table the members in their order, each with its key, its quoted name and its place. An object
   is written from it if every place has the same key at the same age, as a plain data property. 64 tables are kept, by the
   hash of a key and two sizes. A place learns a new table once in 256 objects that it does not know: forms that share a
   place and names that never repeat must not pay for one each time. Only keys are kept, no values, and no key that is cut
   out of a large text, which it would keep alive. Names go through `quotedKey`, which refuses an index, `toJSON` and long
   names, as for records.
2. The value writer is split: `buildJsonValue` writes what holds no other value, `buildJsonContainer` decides between
   arrays, objects and values that are not plain.
3. A buffer of up to 65,536 units serves the next text; the text gets units of its own. The array for the order of entries
   is made with the first object that needs it.
4. One unit and one digit are written without a loop, words of up to five units too.

## Acceptance criteria

- The same texts as node on both backends for literals with the same keys in another order, deleted, hidden or computed
  members, accessors, `toJSON`, index keys, 0 to 33 members, and many forms that share the kept places. An earlier text
  stays what it was.
- No loss for records, arrays, dictionaries, numbers and texts.
- Quality: the new way is a module of its own and reuses the steps for a name, a value and the end of an object.

## Result

µs for 200 objects, fastest of alternating processes, 2027-01-01, against main d6eb5b5262, equal texts:

| Program                        | WasmGC before | after | linear before | after | V8 |
| ------------------------------ | ------------- | ----- | ------------- | ----- | -- |
| 3 fields                       | 29            | 22    | 27            | 22    | 13 |
| 12 fields                      | 92            | 61    | 86            | 61    | 35 |
| 4 texts                        | 54            | 43    | 53            | 43    | 19 |
| nested object and list         | 58            | 46    | 57            | 44    | 28 |
| three forms in turn            | 27            | 20    | 26            | 20    | 11 |
| 100 calls with a small literal | 20            | 13    | 17            | 13    | 9  |
| 1,000 integers                 | 22            | 18    | 19            | 17    | 12 |
| names that never repeat        | 37            | 37    | 34            | 37    | 13 |
| one field or another, 200 calls | 54           | 44    | 37            | 41    |    |
| other order in turn, 200 calls | 49            | 39    | 35            | 38    |    |
| same first name, 200 calls     | 53            | 51    | 37            | 45    |    |

Parsed objects, decimals and short texts gain 2 to 11 %, a long text stays. A module with the writer grows by 2 kB, and
keeps up to 128 kB for the buffer once it wrote a text that large.

A fresh-context review found no difference from node in random and hand-made programs on both backends, and two costs that
are fixed: forms that share a place threw each other out with each object (54 to 97 µs), and a kept key could hold the
large text that it was cut out of.

Tests: `tests/issue-10827-json-known-tables.test.ts`.

## Limits

- Literals still take 1.5 to 2.2 times as long as V8. What is left is in the values: a text of four units costs 28 ns,
  V8 13.
- Objects that are not written from a kept table, because their names never repeat or another form has their place, lose 8 to
  20 % on linear memory. On WasmGC they do not.
