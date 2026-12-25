---
id: 9314
title: "Long strings cross to JavaScript in one call, through wasm:js-string (option)"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: strings
goal: performance
related: [9168, 9300]
---

# #9314 — Long strings cross to JavaScript in one call, through `wasm:js-string` (option)

## Problem

Since #9300 a string crosses the exports of an IR-path module as three code units per call. That suits short strings; 16,384
units still take 177 µs in and 222 µs out (Chromium 159). An engine can copy a whole string by itself: `wasm:js-string` has
`intoCharCodeArray` and `fromCharCodeArray` for the `(array (mut i16))` that js2's strings have inside.

Project-lead decision (2026-12-25): `wasm:js-string` at the boundary only, as an option for programs that run in a JavaScript
engine, never inside the program. This is an exception to "no new host imports"; without the option nothing changes.

## Implementation Plan

- Option `jsStringBuiltins` (`--js-string-builtins`), with `ir: true` and WasmGC. Linear memory refuses it: it has no such array.
- `src/shared/contracts/text-copy-abi.ts` is what both sides agree on: a string waits in the exported global `__js2b_mailbox`.
  The bridge's `text_receive` and `text_send` call two new runtime functions, `js.object.text-from-mailbox` and
  `-to-mailbox`.
- Their rows are in `src/backend/wasmgc/resources/native-text-copies.ts`. They know js2's strings and hand the array of code
  units to a helper of their own. The helper is a service of the host like the clock and the page
  (`src/runtime/platform/embedder/host-services.ts`): only that file knows the import.
- `src/runtime/value-bridge.ts` uses the mailbox where a module exports one.
- Without the option the bridge has no such functions, so the module stays byte-identical and imports nothing. (Programs
  that use `document` do change, see the next point.)
- The requests of a web page (#9168) use the string operations of #9300 instead of `text += String.fromCharCode(c)`.
- Quality: no second import mechanism, no second driver; the declarations of `TEXT_CALLS` exist once (`TEXT_CALL_TYPES`).

## Result

Microseconds per call, fastest of 12 series, 2026-12-25. "In" is `(s) => s.length`, "out" is `(n) => "abcdefgh".repeat(n / 8)`.

| Code units | Chromium 159 in | out | Node 24.24 in | out |
|---|---|---|---|---|
| 64 | 1.7 → 1.2 | 1.9 → 1.3 | 2.9 → 2.1 | 3.2 → 2.0 |
| 1,024 | 12 → 2.0 | 15 → 2.0 | 14 → 3.1 | 17 → 2.6 |
| 16,384 | 177 → 17 | 222 → 14 | 350 → 22 | 245 → 13 |

At 8 units both ways take 1 to 3 µs, which is not the copy. 50 small objects in and out: 824 → 755 µs. The module of
`(x) => x` and `(s) => s.length` is 0.9 kB smaller with the option (139,461 → 138,595 bytes).

A program in a web page, Chromium 159, µs per operation on a real element, before → after (without the option, which makes no
difference there):

| Operation | Before | After |
|---|---|---|
| `p.textContent = ` 8 / 64 / 1,024 units | 10 / 14 / 98 | 8.2 / 11 / 84 |
| read `p.textContent` of 8 / 64 / 1,024 units | 8.0 / 15 / 116 | 5.4 / 6.7 / 30 |
| build a list of 100 rows (ms) | 3.95 | 2.95 |

Tests: `tests/issue-9314-js-string-copy.test.ts`. The calls run where the engine has the functions (for example Node 22.24).

## Not part of this

- Packs of three units for the page's requests: measured, 100 rows 2.95 → 2.78 ms. Not worth another protocol.
- Keeping JavaScript's string itself for one that is only passed through.
- Linear memory: a copy through its exported memory needs no import.
