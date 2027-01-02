---
id: 11089
title: "JSON.parse does not say what is wrong with a text and where"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: bug
area: runtime
goal: npm-library-support
sprint: Backlog
related: [9137, 9239, 9623, 11039]
layer-budget-allow-built-ins:
  count: 107
  reason: "2027-01-02: finding the fault of a JSON text and quoting it is new behaviour (380 lines of library source); the parser's unused variants and repeated idioms pay for 300 of them, what is left of the parser is in use"
---

# #11089 — the SyntaxErrors of JSON.parse say what and where

## Problem

```js
JSON.parse('{"a": tru}');
// Node: Unexpected token '}', "{"a": tru}" is not valid JSON
// js2:  Unexpected token in JSON
```

The language leaves the words open, but packages read them: ajv's `parseJson` takes the position from
`/position\s(\d+)(?: \(line \d+ column \d+\))?$/` and compares it with its own parser (2 tests of
`spec/jtd_parse_proto` and others fail, `tests/dogfood/own-tests/run.mjs --package ajv`, 2027-01-02), and a test of
zod 4.6.7 compares the whole message.

## Implementation Plan

- `src/stdlib/json/parse-errors.ts`: library function `Json_errorText(data, start, end)`. It runs only after the parser
  has refused a text, reads the text again to its first fault and answers V8's message. So the parser keeps no position
  and pays nothing for texts without a fault.
- `src/runtime/wasmgc/values/json-parse-*.ts`: every refusal is one instruction sequence, `refuse`, instead of eleven
  messages chosen where the parser stops. The cursor also holds where the text starts.
- Removed: the parser's variants that no caller uses (numbers without the exact conversion, arrays without an index,
  unchecked escapes, a parse without records), and the repeated "at the end of the text" and "next unit" sequences.
- `native-json-parse.ts` reserves the library function as an own helper, as the Date rows do.

### Acceptance criteria

- The message is V8's for every text that `JSON.parse` refuses, also for a part of a longer string and with a reviver.
- `JSON.parse` of a valid text is as fast as before.
- One place decides the messages of `JSON.parse`.

## Result

- Test: `tests/issue-11089-json-parse-errors.test.ts` (known faults and 200 random texts, compared with Node).
- The library function evaluated in Node against V8: 292,078 random faulty texts, no difference.
- 400 times `JSON.parse` of 165 kB: 505 to 621 ms after, 533 to 596 ms before (5 runs each, by turns, busy machine). A
  program with `JSON.parse` grows from 696,590 to 700,802 bytes.
- A refused text costs a second reading and one buffer of its size, which holds the open brackets.
- Not part of this: `JSON.rawJSON` refuses `{}`, ` 1` and the empty string with other words than V8
  (`src/ir/program/dynamic-raw-json.ts`).
