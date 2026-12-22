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
  is a NaN. The backend makes it the canonical NaN there, and does the same with a NaN that a host passes to an exported
  function. JavaScript cannot see the difference.

### Static data

An initializer may create a sequence by its length.

### Not in this issue

QuickJS placement of objects, functions and arrays; speed; reclaiming memory. They are steps 9 and 10 of #8379.

### Acceptance

- `tests/dogfood/acorn-prepared-standalone-corpus.mjs --backend linear`: 23/23 files and 2/2 API cases, no GC type in the
  module, Acorn's source unchanged.
- The programs of `tests/fixtures/prepared-proving-programs.json` behave the same on both backends.
- WasmGC output is byte-identical to main for those programs and for Acorn.
- Code quality: fewer backend conditions than before, none added in `src/ir` or `src/runtime`.

## Result (2026-12-22)

- Acorn's corpus on linear memory: 23/23 files and 2/2 API cases, Acorn's source unchanged. The module has 3,884,065
  bytes, no import, and only function types.
- The 805 proving programs, compiled for both backends by `scripts/prepared-backend-parity.mts`: 764 behave the same,
  and both backends refuse the other 41 with the same message.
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
asked for the `host` target, which left main with #8110. With `standalone` 30 WasmGC rows that were marked as known
failures (#8116) pass again. Five more, in the Boolean presentation test, are refused before the presentation; they now
state that refusal instead of the later one they expected.

### Known limits

- An exported function hands a dynamic value out as the raw 64-bit `JSValue`. A host needs an adapter to read it; WasmGC
  hands out an `externref`.
- Memory is never freed. When it cannot grow any more, the program traps without a message.
- A local declared without null but read before it is set reads as address zero; WasmGC traps.
  The backend does not check that yet.
- The parity script sees numbers, traps and that an exception was thrown, not what an object, a string or a thrown value
  holds. 320 of the 764 equal programs end with an exception. The review compared the thrown values: all agree.

### Review (2026-12-22)

One adversarial review with fresh context at 656179dabc. Verdict: fix first. It ran about 200 programs of its own and 810
random ones and found none that computes something else on linear memory.

| Finding | Answer |
|---|---|
| Scripts with a literal `eval`, or with a dead binding that cannot compile, were still refused on linear: the front door asked for the output target | Fixed: it asks `preparedBackendTarget`; six rows in the test |
| A value that may be null passed for a type without null, so a later read did not trap | Fixed: the backend refuses it. Two runtime bodies did it (`bigint-format-wide`, `scan-ascii-word`) and declare their buffer correctly now |
| A NaN of the host could become a tagged value | Fixed; without it `typeof` a boxed parameter answers something else than `number` |
| `f64.promote_f32` and static initializers were not tested | `promote_f32` has a test; the three initializer cases no program needs are gone |
| Two changed conditions in `legality.ts` had no effect | Reverted |
| The parity helper hides what a thrown value is, and its compile step was written twice | One helper; the limit is stated above |
| The issue said 35 rows pass again | 30; corrected above |
| `NeutralEmitter.backend` is still named `wasmgc` | Says why at the field. The name is asked in `lower-generic.ts`, which #8447 is splitting; renaming it follows that |

Not from this change: `for (var i = 1000000000; i < 5000000000; i += 1000000000)` wraps at 32 bits and never ends, on both
backends.
