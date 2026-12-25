---
id: 9300
title: "Strings cross between JavaScript and an IR-path module far too slowly"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: strings
goal: performance
related: [8932, 8980, 9168, 9216]
loc-budget-allow:
  - src/ir/from-ast.ts # 2026-12-25 (#9300): one line, since a call of the bridge now has a result.
---

# #9300 — Strings cross between JavaScript and an IR-path module far too slowly

## Problem

On the IR path every code unit of a string cost about 215 ns on its way in and 145 ns on its way out (WasmGC, Node 22). A
call from JavaScript into Wasm costs about 5 ns. The rest was the value bridge's own code: it is untyped JavaScript, so
`text += String.fromCharCode(c)` made a string per unit and joined them through the dynamic `+`.

## Implementation Plan

- The bridge fills and reads a string through three operations that the realm has already: `js.object.string-buffer`,
  `string-buffer-put` and `string-char-code-at`. The bridge's source calls them by reserved names (`TEXT_CALLS` in
  `value-bridge-abi.ts`), which `src/ir/realm/bridge-calls.ts` lowers. That file was `run-realm-jobs.ts`, with one such name.
- One call carries three code units, since a double holds 48 bits exactly. No import, no memory, the same source on
  WasmGC and linear memory.
- `value-bridge-handles.ts` owns the new helpers (`packedTextHelpers`). The ordinary path keeps its own (`textHelpers`), and
  its modules stay as they are. `src/runtime/value-bridge.ts` drives both and tells them apart by the export `text_pack`.
- Quality: no new runtime function; the names count only in the bridge's own file.

Considered and measured with small Wasm modules, for 1024 code units (in / out):

| Way | In | Out | |
|---|---|---|---|
| one unit per call | 5.2 µs | 10 µs | the floor of today's protocol |
| an exported memory as a transfer area | 3.1 µs | 1.9 µs | gives every WasmGC module a memory |
| `wasm:js-string` | 1.0 µs | 0.3 µs | an import, only in JavaScript engines: a separate option |

## Result

Microseconds per call, fastest of 15 series, Node 22.24, `ir: true`, base 214fdac77 (2026-12-25). "In" is
`(s) => s.length`, "out" is `(n) => "abcdefgh".repeat(n / 8)`.

| Code units | WasmGC in | WasmGC out | Linear in | Linear out |
|---|---|---|---|---|
| 0 | 1.7 → 2.0 | 1.5 → 1.5 | 1.9 → 2.2 | 2.2 → 2.1 |
| 8 | 3.5 → 1.9 | 2.8 → 2.0 | 4.8 → 2.5 | 3.3 → 2.4 |
| 64 | 18 → 2.8 | 11 → 3.0 | 25 → 3.7 | 13 → 3.7 |
| 1,024 | 222 → 17 | 151 → 19 | 314 → 23 | 172 → 25 |
| 16,384 | 3,481 → 239 | 2,250 → 279 | 4,898 → 337 | 2,619 → 352 |

The module of `export function f(s) { return s.length; }` is 7.4 % (WasmGC, 148,566 bytes before) and 8.7 % (linear, 223,343)
smaller. A module whose exports are declared with numbers only has no bridge and stays byte-identical. An empty string costs up
to 0.3 µs more on its way in, because it now gets a buffer too; from 8 units on every size is faster.

Tests: `tests/issue-9300-strings-cross-in-packs.test.ts`.

## Not part of this

- Objects gain little (50 small objects in and out: 939 → 730 µs), because most of their time is not in the texts.
- The page of a web program (#9168) sends its requests one unit per call. It can use the same operations.
