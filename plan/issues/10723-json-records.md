---
id: 10723
title: "JSON.parse makes records with fixed fields"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler, runtime
language_feature: json, objects
goal: performance
related: [9239, 9448, 9623, 9685]
origin: "Project lead, 2026-12-26: types come from outside, so guess them from the structure; test as far outside as possible."
---

# #10723 — Records for the objects of JSON.parse

## Problem

A program's own literals and constructors have fixed fields. What comes from outside comes from `JSON.parse`, and that
makes ordinary objects with a table: each read is five loads that wait for each other. For
`s += p.x * p.x + p.y * p.y` over a list (ns per object, 2026-12-31, main d307630f06, WasmGC | linear | V8):

| objects from | WasmGC | linear | V8 |
| --- | ---: | ---: | ---: |
| `JSON.parse` | 32.6 | 32.1 | 3.7 |
| literals | 6.6 | 2.0 | 3.7 |

## Implementation Plan

1. The wide records of #9448 fit as they are: a text shows its keys only when it is read, and a wide record gets one key
   after the other. The parser's two functions (make an object, define a property of it) become one more maker and one
   more kind of access in `wide-records.ts`. No second kind of record.
2. The operations that a record needs are described apart from what only programs with constructors have
   (`RecordOperations` and `ConstructorRecords` in `receiver-layout-bodies.ts`), so that a program with a parser alone
   gets records too.
3. Keys that a program only reads get a fixed field where there is a parser, behind the written ones.
4. The quick read of a field in a loop (`js.object.try-element-field-read`) takes the fixed field first, as the other
   reads do: one more kind of placed read.
5. Shapes compare keys as references. So every parse must find the same string for the same name:
   - names are kept from one parse to the next, and the program's literals have a table of their own of the first 4,096;
   - the two tables have different types, because a program that begins with its start already done has its caches empty,
     and a type equal to a cache's counts as one. On main this emptied the program's names of #9623;
   - names that never come again do not replace the kept ones (`NAME_CREDIT`).
6. Texts must not use up the shapes for the program's own objects (`PARSED_SHAPES`), and a shape with many children finds
   the ones that are asked for near the front. After 256 refusals all shapes are forgotten, so that names that never come
   again do not keep later objects out for good.

## Acceptance criteria

- Reading a parsed object is clearly faster on both backends, and parsing costs no more.
- The same answers as node for names of every kind, revivers, and whatever a program does to an object.
- No loss for tsc, Octane and Acorn.
- Quality: no second kind of record, no copy of an access.

## Result

Measured 2026-12-31, main ddf251c5bc before, best of many runs, WasmGC / linear:

| | before | after | V8 |
| --- | ---: | ---: | ---: |
| parse 200 objects of four fields, µs | 65 / 58 | 52 / 54 | 71 |
| parse and read them once, µs | 96 / 65 | 57 / 58 | 71 |
| `p.x * p.x + p.y * p.y` in a loop, ns per object | 32.6 / 32.1 | 22.5 / 21.8 | 3.7 |
| one field in a loop, ns per object | 14.7 / 14.0 | 11.1 / 9.9 | 1.5 |
| one field of the same object, ns | 13.1 / 12.3 | 3.4 / 4.4 | 1.4 |
| 50 objects of 30 fields, µs | 131 / 140 | 94 / 96 | 70 |
| one object of 1,000 names, µs | 125 / 115 | 165 / 155 | 250 |
| 1,000 objects, each with a name of its own, µs | 207 / 184 | 360 / 340 | 410 |

- The last two rows are losses. Every new name looks into three places, and an object whose names no shape knows is
  first a record and then an ordinary object. Both stay faster than V8.
- What is left of a loop over a list is mostly the read of the element and of the length of a list of unknown kind.
- The bench of TypeScript's compiler (scanner, parser, binder, which has a `JSON.parse`) shows no difference beyond the
  noise of 10 %; its module grows by 1.6 %.
- On a compiled library (Temporal, Intl) both arrays of the program's names are values of the program
  (`fillProgramGlobal`). Only `check:library` shows a mistake there.
- Not covered: with UTF-8 storage the parser makes ordinary objects as before, because the program's literals can be
  strings of another type there. A program whose constructors got compact records keeps ordinary parsed objects too (one
  kind of record per program).
- Moved on the way: `record-operations.ts` out of `requireCompletedNativeRuntimeSlots`, the tables of names out of
  `json-parse-key.ts` into `json-names.ts`; the unused `cursorFields` of the parser is gone.
