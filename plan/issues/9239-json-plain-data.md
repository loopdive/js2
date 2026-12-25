---
id: 9239
title: "JSON.stringify of plain data into one buffer, JSON.parse with kept names and direct properties"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
task_type: performance
area: runtime
goal: performance
---

# #9239 — JSON of plain data

## Problem

On the Prepared path (WasmGC, 4-core cloud machine, 2026-12-25, branch of PR 9100), writing 100 times 500 small records
takes 152 ms with `JSON.stringify` and 10 ms in V8; reading a similar text takes 104 ms and 29 ms. Profiles show:

1. **stringify** runs the specification's steps for each value: look for `toJSON` up the prototype chain, list the
   names, get each property, and make several strings per property that are joined afterwards.
2. **parse** converts every number with big integers (`decimalFromSpan`), defines every property through the general
   `[[DefineOwnProperty]]`, and makes a new string, whose hash is computed again, for every name of every object.

## Implementation Plan

**Writer (new: `src/runtime/wasmgc/values/json-plain-bodies.ts` walks the values, `json-output-bodies.ts` has the
buffer and what goes into it, `src/backend/wasmgc/resources/native-json-plain.ts` reserves both).** Plain data is null, booleans, numbers, strings, dense arrays without holes, and ordinary objects with data
properties under names, where no `toJSON` can be found: neither on the value nor on %Array.prototype% and
%Object.prototype%, which are the value's prototypes. Writing it runs no code of the program, so nothing can observe the
order of steps, and one growing buffer takes the text. Anything else ends the writing without an answer and the general
algorithm starts at the beginning. `jsonText` (`dynamic-json-stringify.ts`) asks the writer first where there is neither
a replacer nor an indentation; both routes to `JSON.stringify` go through it. Units that need an escape are written by
the pieces of the existing quote function (`qQuoteBuilders`), which take their locals as a parameter for it.

**Numbers in a text (`json-parse-bodies.ts`).** `decimal-fast-binary64.ts` (#8959) has a correctly rounded conversion
without big integers, which `Number(text)` uses. The parser collects the digits as a 64-bit integer and asks it for up to 19 digits without an exponent; the exact conversion remains for the rest.

**Properties (`native-json-parse.ts`).** The parser's object is new, ordinary and extensible, and no code has seen it.
Its properties go straight into the property map with `buildOrdinaryObjectNewDataEntry`, which object literals use.

**Names (`json-parse-key.ts`, new).** One parse keeps up to 64 names by their hash. The hash is computed while the name
is scanned and stored in the string, so the property map does not compute it again. Names with an escape go through the
general string function. The hash's constants get one home (`NAME_HASH`).

The ordinary pipeline shares `json-parse-bodies.ts` and keeps its output: each of these is optional in the bindings.

### Acceptance criteria

- Every text and every value as in the JS engine on both backends, including `toJSON` in all places, accessors, cycles,
  duplicate names, `__proto__`, revivers and numbers at the edges of rounding.
- The two programs above take at most a third and a half of the time.
- **Code quality:** no second formatter, scanner of digits or property insertion; one builder per function; each new
  module has one concern; no size-budget grant.

## Result

Best of 9 runs, WasmGC, 4-core cloud machine, 2026-12-25:

| Program | before | after | V8 |
|---|---|---|---|
| write 100 × 500 records | 152 ms | 24 ms | 10 ms |
| read a text of 500 records | 104 ms | 37 ms | 29 ms |
| make, write, read and add up 300 × 500 records | 416 ms | 290 ms | 125 ms |

`tests/issue-9239-json-plain-data.test.ts` compares 15 programs and 300 random values with the JS engine on both
backends. Outside the repository 1,300 more random texts answer the same.

The ordinary pipeline's modules are byte-identical (three programs with JSON, two targets).

`JSON.stringify` of a `Date` traps on this path with and without this change; that is not part of this issue.

## Review

A reviewer with fresh context ran about 130 programs against Node and found no wrong text, order, error or parsed value.
Fixed:

- strings of 2^27 code units, and flat lists of long strings, trapped because only containers looked at the text's
  length: every string and every member does now, and longer texts are the general algorithm's;
- an object that had had a million names took a buffer of that size: with more than four times its map's places it is the
  general algorithm's;
- primitives took twice as long as before: the writer leaves them to the general algorithm;
- the escapes were written a second time, with a table of their own: the quote function's pieces are used now;
- the buffer has its own module, and the order of the names its own function.

Kept: `buildJsonInteger`. The digit loop of index keys makes a string per number, which is what this change avoids.
