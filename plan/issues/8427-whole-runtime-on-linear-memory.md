---
id: 8427
title: "Linear memory runs the whole native runtime: Acorn compiles and passes its corpus"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: m
complexity: L
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir, runtime, backend
language_feature: compiler-internals
es_edition: multi
goal: ir-full-coverage
parent: 8379
depends_on: [8417]
related: [7354, 8380, 8381, 8405]
origin: "Steps 4 to 8 of #8379: values, objects, functions and the rest of the realm on the linear backend"
---

# #8427 — Linear memory runs the whole native runtime

## Problem

Since #8417 every runtime body is neutral, so the linear backend could lower all of them. Programs still do not get there.
About 30 places in the IR ask `backend === "wasmgc" && target === "standalone"` before they use the native runtime, and
the physical plan refuses allocations and exceptions on linear.

## Implementation Plan

### The two questions are separated

- The **target** says whose runtime it is. `standalone` means the program brings its own. That holds for linear memory
  too, so `preparedBackendTarget("linear")` answers `standalone`.
- The **backend** says how objects are stored. Only the ledger, the linear backend and the GC program passes ask for it.
- So the 30 places drop the backend half of their condition. No condition for linear is added anywhere.
- One lowering serves both backends: `NeutralEmitter` and `fillPreparedPrimaryUnit` lose their backend parameter.

### Values without an object

- A declared type says its role in the value model (`role` on the type definition: string, number, Boolean, `undefined`).
  The role map that travelled beside the program (#8381) goes away.
- A number and a Boolean are a `JSValue` and nothing else, encoded as QuickJS does under NaN boxing
  (`JS_FLOAT64_TAG_ADDEND`, `JS_TAG_BOOL`). Creating, reading and testing them needs no memory.
- `undefined` stays one static record, whose `JSValue` has the tag `JS_TAG_UNDEFINED`.
- A double that came from foreign bits (`f64.reinterpret_i64`, `f64.promote_f32`) could look like a tagged value when it
  is a NaN. The backend makes it the canonical NaN there. JavaScript cannot see the difference.

### Static data

Initializers may read an earlier global, box a small integer and create a sequence by length.

### Not in this issue

QuickJS placement of objects, functions and arrays; speed; reclaiming memory. They are steps 9 and 10 of #8379.

### Acceptance

- `tests/dogfood/acorn-prepared-standalone-corpus.mjs --backend linear`: 23/23 files and 2/2 API cases, no GC type in the
  module, Acorn's source unchanged.
- The programs of `tests/fixtures/prepared-proving-programs.json` behave the same on both backends.
- WasmGC output is byte-identical to main for those programs and for Acorn.
- Code quality: fewer backend conditions than before, none added in `src/ir` or `src/runtime`.

## Result (2026-12-22)

- Acorn's corpus on linear memory: 23/23 files and 2/2 API cases, Acorn's source unchanged. The module has 3,883,799
  bytes, no import, and only function types.
- The 805 proving programs, compiled for both backends by `scripts/prepared-backend-parity.mts`: 765 behave the same,
  and both backends refuse the other 40 with the same message.
- Array literals, object literals and the benchmark `mixed/fibonacci` were refused on linear before; they run now.
- WasmGC output is byte-identical to main `b96f08b9a0`.

Speed, Acorn parsing itself (thread CPU in ms, median / minimum of 15 parses after 20 warm-ups, load 60 to 100):

| V8 | WasmGC | linear | linear prototype (#8379) |
|---|---|---|---|
| 8.55 / 6.72 | 41.90 / 39.60 | 84.97 / 81.07 | 51.55 / 46.43 |

Linear is half as fast as WasmGC. The WasmGC program passes (compact objects, merged property reads) do not run on it, and
objects do not have QuickJS placement yet. Both are steps 9 and 10 of #8379.

### Tests

Tests that pinned "linear refuses the native runtime" now pin that it uses the same one. The presentation tests still
asked for the `host` target, which left main with #8110; with `standalone` 35 WasmGC rows that were marked as known
failures (#8116) pass again, and their marks are gone.

### Known limits

- An exported function hands a dynamic value out as the raw 64-bit `JSValue`. A host needs an adapter to read it; WasmGC
  hands out an `externref`.
- A host that passes a NaN with a payload of its own to an `f64` parameter could forge a tagged value. The backend makes
  NaNs canonical where the program creates them from bits, not at the parameters of exported functions.
