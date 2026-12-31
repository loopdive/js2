---
id: 9623
title: "Objects of JSON.parse get the property names of the program's own literals"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: runtime
language_feature: JSON
goal: performance
related: [9239, 9569]
origin: "Project lead, 2026-12-25: improve what is guessed and proven about values from outside as far as possible. Objects of JSON.parse are the most frequent such values, and reading them was the slowest."
---

# #9623 — JSON.parse makes objects with the names of the program

## Problem

A program reads `p.x` by the string of its literal `"x"`. The key of a parsed
object is another string with the same text, which the parser made. The lookup
first compares the two references, and where they differ the two texts. The
literal's remembered place in the table is of no use either, because only an
equal reference confirms it.

Measured on 2026-12-26, one pass over 200 objects of unknown type with
`s += p.x * p.x + p.y * p.y`, ns per object, best of 60:

| object from | WasmGC | linear memory |
| --- | --- | --- |
| `JSON.parse` | 108 | 96 |
| object literal | 48 | 41 |
| class instance | 25 | 19 |

## Implementation Plan

- `src/runtime/wasmgc/values/json-parse-key.ts` already keeps the names of one
  parse in 64 places by their hash (#9239). A parse now starts with a copy of a
  global that holds the program's literals in the same places. The lookup of a
  name stays as it is.
- `programNames` in the same file builds that global. Where two literals share a
  place the first one wins. The program's own literals come before those of the
  runtime.
- `src/backend/wasmgc/resources/native-json-parse.ts` reserves and fills it. It
  is a program's value (`fillProgramGlobal`), so a stored library, whose parser
  is compiled already, gets the names of each program at that program's start.
- With UTF-8 storage a literal can have another type, so the global is empty.

Both backends share this code. No new helper, no change to the lookup.

## Acceptance criteria

- Reading parsed objects costs about as much as reading literals.
- Parsing is not slower, the module grows by less than 0.5 %.
- The results of #9239, #7771, #9137, #8635 and #9338 stay the same.

## Result

| ns per object | before | after |
| --- | --- | --- |
| WasmGC | 108 | 48 |
| linear memory | 96 | 42 |

Parsing a text of 200 objects takes 21 to 28 µs before and after, a text of one
property 0.11 to 0.16 µs; the differences are within the noise of four
alternating runs. The module grows by 151 bytes (WasmGC) and 332 bytes (linear
memory) of 87 and 141 KB. One `it` of `tests/issue-8360-prepared-raw-json.test.ts` fails with
and without the change.

Left: a literal's object is still a hash table, which is why 48 ns remain
against 1.5 to 2.6 ns in V8.
