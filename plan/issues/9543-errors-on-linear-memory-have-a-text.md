---
id: 9543
title: "JavaScript reads the errors of programs on linear memory"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: exceptions
goal: ir-full-coverage
related: [9181, 9261, 9298, 9177]
---

# #9543 — JavaScript reads the errors of programs on linear memory

## Problem

Found by typing programs into the playground of main 552b9ba5a (2026-12-25), on both backends:

- On linear memory every uncaught error was `[object WebAssembly.Exception]`, without its name and message, in the
  playground and for any JavaScript that calls an export. On WasmGC it has both since #9181.
- The playground compiled with `ir: true`. What the IR path lacks then failed only when it was reached, instead of with
  the message that names it and `--no-ir` (#9177).
- In the development server of the playground every program that throws ended in "moduleExceptionToHost is not a
  function": the bundle it serves did not have that function. The published site is built from the sources and has it.
- `window.dispatchEvent(…)`, which a program in an element does not have, was "not a function of the page's object".

## Implementation Plan

- `ir-program-presentation.ts` asks for the exception reader on linear memory too. It is neutral code, so nothing new is
  lowered. `moduleExceptionToHost` passes on the thrown value, which on linear memory is an `i64`.
- The reader costs 12 KB, so a program that cannot throw must lose it. `evaluated-startup.ts` leaves its exports out
  where no `throw` is left, as `started-heap.ts` does; both ask `readsThrownValue`.
- That needs to know which code can run. Linear memory kept every function in its table. `LiveCode` now follows an
  indirect call to the functions of the table with its type, compared as Wasm does (`canonicalTypes`).
- The playground leaves out `ir`, its bundle has the function, and a test compares the bundle with the imports of the
  playground's files. Its hint "Try WasmGC" goes: both backends refuse the same things by name now.

## Acceptance criteria

- The tests of #9181 about thrown values pass on both backends.
- A program on linear memory that cannot throw has no reader.
- Code quality: one predicate for both backends, one rule for reachable code, no new module.

## Result

The tests of #9181 about thrown values pass on both backends, and the 805 programs of
`scripts/prepared-byte-identity.mts` (WasmGC) keep their bytes. In Chromium the examples and benchmarks of the
playground run on both backends, and an own program that throws shows its error.

Sizes on linear memory in bytes, main 552b9ba5a against this change:

| Program | before | after | before, `optimize: 3` | after, `optimize: 3` |
| --- | --- | --- | --- | --- |
| `export function f(a: number) { return a + 1; }` | 22,046 | 15,200 | 8,517 | 9,949 |
| `console.log("hi")` | 29,148 | 24,129 | 14,410 | 16,714 |
| `export function g(a: string) { return a + "!"; }` | 206,291 | 218,558 | 160,335 | 184,462 |

The last one grows because the reader accepts any value, so that the property lookup loses special cases. WasmGC pays for
the same. A program that spends its time on property lookups, `map` and caught errors takes as long as before (best of 9 runs:
37 to 40 ms on both sides).

## Limits

- Of numbers, JavaScript reads only a thrown small integer, and only on WasmGC. Other numbers, Booleans, `null`,
  `undefined` and bigints are "a value that JavaScript cannot read" on both backends; linear memory adds the integers.
- A program without `console` or a property lookup that throws a text at its start has no reader on either backend.
- With an import, or with `deferTopLevelInit`, the reader stays although nothing throws, as on WasmGC.
