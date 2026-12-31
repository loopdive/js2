---
id: 10772
title: "JSON.stringify writes objects with fixed fields without giving them a table"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler, runtime
language_feature: objects, json
goal: performance
layer-budget-allow-built-ins:
  count: 130
  reason: "2026-12-31: four steps of the writer of plain data become functions that records share; the copies they replace are already taken out here"
layer-budget-allow-output:
  count: 212
  reason: "2026-12-31: a way to write records from their shape is new (wide-record-json.ts); this layer has no older way that it replaces, records without it still get a table"
related: [9239, 9448, 10723, 10765]
origin: "Found while measuring JSON.stringify against V8 (project lead: overtake V8)."
---

# #10772 — Records as JSON

## Problem

`JSON.parse` and constructors make objects with fixed fields (wide records, #9448, #10723). `JSON.stringify` reads the
property table of an object, and a record that is asked for its table becomes an ordinary object for good. So

- writing 200 parsed objects took 54 µs, V8 18 µs: for each name it asked whether it is an index, sorted the entries by
  their age and quoted the name again;
- every later read of these objects was slower too: a loop over 1,000 of them took 36 µs instead of 24 once they had been
  written.

## Implementation Plan

1. `wide-record-json.ts` (new, beside the other operations on wide records) puts a way for records in front of the writer
   of an object. The members come from the shape: a list of the keys in their order and, for each, its quoted name with the
   colon. Both are made once per shape and kept in it (`SHAPE.members`, `SHAPE.quoted`).
2. The runtime's writer (`json-plain-bodies.ts`) gives it the steps: `quotedKey`, `memberName`, `memberValue`, `close`. The
   value of a member and the end of an object are the same code for both ways.
3. A shape is refused, and its objects take the writer's own way, where a name is a symbol, an index (those come first),
   possibly `toJSON`, or longer than 64 units, and where the prototype is not %Object.prototype%.
4. The writer's own way asks whether a name is an index only where it starts with a digit.

## Acceptance criteria

- The same texts as node on both backends, for names of every kind, values without a text, changed prototypes, accessors,
  frozen objects, cycles, and objects that are read and changed after they were written.
- Written records stay records, where their prototype is %Object.prototype%.
- No loss for object literals and arrays.
- Quality: one new module for the new way, no second copy of the steps for a value or the end of an object.

## Result

µs, fastest of 5 alternating processes, 2026-12-31, against the branch of #10765, equal results:

| Program | WasmGC before | after | linear before | after | V8 |
| --- | ---: | ---: | ---: | ---: | ---: |
| write 200 parsed objects with 4 names | 54.4 | 36.4 | 50.9 | 31.0 | 17.7 |
| the same, 100 objects, each by itself | 27.9 | 21.4 | 28.8 | 19.6 | 12.1 |
| write 1,000 parsed objects, one inside each | 423.6 | 314.4 | 371.5 | 208.0 | 136.3 |
| parse and write these | 1,040 | 787 | 932 | 655 | 683 |
| read two fields of 1,000 written objects | 36.1 | 23.8 | 32.9 | 19.0 | 3.4 |
| write 200 object literals with 3 names | 31.7 | 31.0 | 29.8 | 26.9 | 13.0 |
| write 500 texts | 24.0 | 24.9 | 25.8 | 26.8 | 17.9 |
| write 1,000 integers | 23.2 | 23.2 | 19.1 | 19.1 | 11.6 |

- A list of texts takes 3 to 4 % longer, although nothing in its way changed: engines lay out the larger writer differently.
- Object literals are no records in a program without classes, so they keep the longer way.
- **Not covered:** instances of classes and constructors, whose prototype could have a `toJSON`, still get a table (200
  instances: 163 µs before and after). In a small program with classes the compact records are chosen instead of the wide
  ones, and then parsed objects gain nothing either (85 and 84 µs to parse and write 200).
- The module grows by 0.8 kB on WasmGC and 1.2 kB on linear memory where the program has wide records, by at most 55 bytes
  elsewhere.
- Octane and Acorn on WasmGC: the same code. Acorn on linear memory: no change.
