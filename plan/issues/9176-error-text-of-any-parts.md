---
id: 9176
title: "Prepared path: the text of an error whose name or message is no string"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
es_edition: ES5
goal: ir-full-coverage
sprint: current
related: [7354, 8686, 8927]
---

# #9176 — The text of an error whose `name` or `message` is no string

## Problem

```js
var e = new Error("x");
e.message = 7;
String(e); // stops the program with a trap that no `catch` sees
```

`js.object.error-to-string(object)` reads `name` and `message` itself and has no ToString of a number, a Symbol or an
object, so it aborts on one. The `stack` accessor (#8686) already works around it: it converts both parts, stores them
in a fresh record and has the realm read them out of that again.

## Implementation Plan

- New module `src/ir/program/error-text.ts`: `errorText` reads `name` and then `message`, converts each with the
  program's ToString (undefined reads as "Error" and as ""), and has the realm join the two strings. The call of
  Error.prototype.toString, the conversion of an error and the `stack` accessor all use it.
- `js.object.error-to-string(name, message)` only joins two strings. Its own reads, its tests for undefined and its trap
  go, and so does the record of `headerLine` in `dynamic-error-stack.ts`.
- A part may be an error again, so the conversion of an error re-enters ToPrimitive: `error` joins
  `REENTRANT_CONVERSION_FAMILIES`, which gives the shared conversion an owner in a program without a startup
  initializer. Written in place, it would expand without end.

Acceptance criteria: one rule for the text of an error, in one module; no trap left in the realm's body; the tests of
#8686 and #8927 pass; `Error/prototype/toString/tostring-message-throws-symbol.js` passes on the IR path.

## Result

- `Error/prototype/toString/tostring-message-throws-symbol.js` passes, and so do the programs above.
- 805 programs of `scripts/prepared-byte-identity.mts` against main 0a98d1012: 804 byte-identical; the other one is a
  module of functions alone that converts a caught value, whose conversion is now a shared function.
- Size: a program that turns an error into text grows by about 2 to 3 KB unoptimized (45,053 to 47,731 bytes for
  `"" + e`), since any part may be a number. The smallest one, `e.toString()` alone, grows from 29,440 to 48,848 bytes:
  it now holds the number formatter.
- Speed: 4,000,000 calls of `e.toString()` take 214 to 246 ms before and after; `"" + e` 408 to 621 ms before and 370 to
  564 ms after (4 cores under load).
