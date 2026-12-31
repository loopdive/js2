---
id: 10258
title: "Hold error messages as text on WasmGC"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: codegen
goal: performance
related: [8853, 10220, 10261]
---

# #10258 — Hold error messages as text on WasmGC

## Problem

A string constant takes two to three bytes per character, because the module writes each character as a number. Since
#8853 the module holds long texts as bytes and makes their strings when code asks. A text that code reads moves only
from 257 characters, as a constant is faster to read. Error messages have 33 to 100 characters, and the calendar of the
playground holds hundreds of them, but making an error takes far longer than asking for its text.

## Implementation Plan

- `literal-texts.ts` asks for one of three uses of a text (`kept`, `message`, `read`) instead of kept or not, with one
  table of the shortest length for each. A text with several uses needs the longest of their lengths.
- `stored-texts.ts` tells the use from the call that takes the text. `native-realm.ts` names the functions that make
  errors, and they reach the pass as `ProgramTextSlots.makeError`, next to the keeper of source texts.
- `text-store.ts` finds a text inside another one for certain from twice the length of its pieces, so those go from 32 to
  16 characters. A review found that messages were stored twice otherwise.
- Correctness: `tests/issue-10258-stored-error-messages.test.ts` and the tests of #8853, #10008 and #10041.
- Code quality: no second pass and no second table; one question replaces the one that was there.

## Result

Bytes on WasmGC with `-O3`, main 54cb14dc7 with #10261, 2026-12-28; linear memory holds its texts as bytes already:

| Program | Before | After |
|---|---|---|
| Calendar | 253,315 | 243,724 |
| A program with numbers and lists | 50,606 | 48,302 |

A length of 17 instead of 33 saves 49 bytes more in the calendar.

600,000 errors thrown and caught take 78 ms with stored messages and 79 ms with constants (best of 25 rounds in turns,
Node 24).

## Left open

Errors that go through `js.object.create-raised-error` take their message in another place, and it stays a constant.
