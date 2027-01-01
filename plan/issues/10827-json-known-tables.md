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
  count: 568
  reason: "2027-01-01: the kept members of a table are new (json-known-tables.ts) and bring two thirds of the gain; the way that looks at each entry stays for objects with many or deleted members; choosing which objects to look up keeps names that never repeat as fast as before"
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
   is written from it if every place has the same key at the same age, as a plain data property. Each of 16
   places, by the hash of the first key and two sizes, keeps four tables. A place learns only from the first four of 1,024
   objects that it does not know, and while many objects are unknown only one of 64 is looked up: names that never
   repeat must not pay. Only keys are kept, no values, and no key that is cut
   out of a large text, which it would keep alive. Names go through `quotedKey`, which refuses an index, `toJSON` and long
   names, as for records.
2. The value writer is split: `buildJsonValue` writes what holds no other value, `buildJsonContainer` decides between
   arrays, objects and values that are not plain.
3. A buffer of up to 65,536 units serves the next text; the text gets units of its own. A larger text keeps its buffer. So does an
   array with 64 places for the order of entries.
4. The way that looks at each entry asks for an own `toJSON` only where an entry is hidden or has a name as long.
5. One unit and one digit are written without a loop, words of up to five units too.

## Acceptance criteria

- The same texts as node on both backends for literals with the same keys in another order, deleted, hidden or computed
  members, accessors, `toJSON`, index keys, 0 to 33 members, and many forms that share the kept places. An earlier text
  stays what it was.
- No loss for records, arrays, dictionaries, numbers and texts.
- Quality: the new way is a module of its own and reuses the steps for a name, a value and the end of an object.

## Result

µs for 200 objects, fastest of alternating processes, one program each, 2027-01-01, against main at the fork point, equal
texts:

| Program                         | WasmGC before | after | linear before | after |
| ------------------------------- | ------------- | ----- | ------------- | ----- |
| 3 fields                        | 30            | 25    | 25            | 20    |
| 12 fields                       | 91            | 67    | 72            | 58    |
| 33 computed names               | 388           | 322   | 261           | 234   |
| literal with 34 fields          | 359           | 319   | 225           | 227   |
| 4 texts                         | 60            | 48    | 49            | 40    |
| nested object and list          | 62            | 47    | 55            | 46    |
| three forms in turn             | 30            | 21    | 24            | 20    |
| five forms with the same place  | 24            | 20    | 20            | 18    |
| 100 calls with a small literal  | 21            | 14    | 16            | 13    |
| 1,000 integers                  | 22            | 19    | 20            | 17    |
| dictionary of 195 names         | 12            | 11    | 10            | 9     |
| names that never repeat         | 38            | 37    | 32            | 30    |
| every other one of these        | 29            | 27    | 24            | 24    |
| one field or another, 200 calls | 52            | 36    | 41            | 35    |
| same first name, 200 calls      | 52            | 47    | 41            | 39    |
| 20 names in 50 forms, 200 calls | 245           | 223   | 190           | 184   |

V8 takes 13 for 3 fields and 35 for 12. Parsed objects and a long text stay within 2 %. Decimals
take 3 % longer on WasmGC without wasm-opt (14.8 and 15.2), and 6 % less with it. A module with the writer
grows by 3 kB, and keeps up to 128 kB for the buffer once it wrote a text that large.

Two fresh-context reviews found no difference from node in random and hand-made programs on both backends. They found
costs that are fixed: similar forms threw each other out, a kept key could hold the large text that it was cut out of,
large texts were copied once more, and counts from a start at compile time kept tables from being learned again.

Tests: `tests/issue-10827-json-known-tables.test.ts`.

## Limits

- Literals still take 1.5 to 2.2 times as long as V8. What is left is in the values: a text of four units costs 28 ns,
  V8 13.
