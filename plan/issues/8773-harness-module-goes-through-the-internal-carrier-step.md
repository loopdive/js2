---
id: 8773
title: "The module test262 runs skips the last back-end step that a user's module gets"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: codegen
language_feature: n/a
goal: ir-full-coverage
sprint: current
parent: 7354
related: [7453, 7984, 8235]
---

# The harness's module goes through the internal carrier step

## Problem

`finalizeInternalGcProgram` is the last step before a Prepared standalone module is encoded: it keeps values in their
internal form, fuses property reads and lifts the invocation context. It returns the module unchanged as soon as an
export has a reference in its signature.

PR 8319 (main aaa6023c, 2026-12-23) gave the Prepared path the `exceptionKindExport` option, which the test262 worker
always sets and a user never does. It exports the exception tag `(externref)` and the reader
`__exn_render_kind(externref, i32) -> i32`. Since then:

- test262 runs a module no user gets, so the queue and the daily run cannot see an error of that step;
- it runs the slower code.

## Implementation Plan

Only JavaScript uses the two exports (`scripts/lib/wasm-exn-render.mjs`: `Exception.getArg(tag, 0)`, then
`__exn_render_kind(payload, slot)`). JavaScript sees an `externref` and an `anyref` alike: checked in Node 22.24 with a
hand-written module whose tag and reader take `anyref`, for a struct, a small integer, a string, `null` and `undefined`.
So nothing has to be converted at the boundary; the step only has to know which exports these are.

| Module | Change |
|---|---|
| `src/ir/types.ts` | `WasmModule.javaScriptExports`: names of the exports only JavaScript reads |
| `src/backend/wasmgc/program/native-exception-kind.ts` | the reader's `fill` defines all three exports, the tag included, and answers those with a reference |
| `src/ir/prepared-program/program-consumer.ts` | records the answer on the module, as it does `invocationContext`; its own export of the tag goes |
| `src/backend/wasmgc/program/internal-gc-carriers.ts` | the boundary check passes over these names |

Not chosen: a conversion at the start of the reader and at each throw and catch. It would make the harness's module
differ from the user's at every throw, which is what this issue removes.

Every other export keeps the rule: a reference in the signature of a user's export, or an imported tag, still leaves
the module as it is.

Acceptance

- Correctness: a module compiled with exactly the test262 worker's options holds no `extern.convert_any` and no
  `any.convert_extern`; the thrown value's name and constructor are read as before. A user's module is byte-identical.
- The pin reads the options from the worker, so an option added there is covered.
- Verdicts and CPU time of 300 ES5 and ES2015 files, before and after.
- Quality: no list of names in the step, no conversion code.

## Result

2026-12-23, against main d92547ea.

- With the worker's options a small throwing program holds no extern conversion: 36,325 bytes, against 36,068 for the
  user's module. The pin (`tests/issue-8773-…`) fails on main.
- Users' modules: the 805 proving programs are byte-identical.
- 300 test262 files, 150 with an `es5id` and 150 with an `es6id` (random, seed 8773), IR path, standalone, 2 workers:
  263 pass, 25 fail, 12 compile errors before and after. **No verdict and no message changes, in either direction**, so
  the step hid no fault in these files.
- Time of the same files, one run per side, 1-minute load 2 to 2.5 on 4 cores. The run before had light other work
  beside it, so differences of a few percent mean nothing:

| | before | after |
|---|---|---|
| compile, sum | 600.6 s | 569.8 s |
| compile, slowest file | 23.1 s | 20.4 s |
| run, sum | 46.6 s | 40.9 s |
| CPU of the whole run | 828.7 s | 897.3 s |
| modules, sum (256 files) | 45.8 MB | 45.0 MB |
