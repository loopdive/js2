---
id: 9274
title: "Proven types reach a module again whose only caller is a typed entry"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
task_type: performance
area: ir
goal: performance
related: [9018, 9065]
---

# #9274 — a typed entry beside the module hides its proofs

## Problem

#9065 gives parameters and results the type that the whole program proves. The object flow takes one file for the whole
program, so every other module has to be one that only passes values: the typed entry of a benchmark
(`src/benchmarks/prepared-compile.ts`) is such a module.

Since #9018 the entry gets a function for the host, `function run$host(n: number): number { return +run(+n); } export
{ run$host as run };`. `onlyPassesValues` does not know the syntax in it, so nothing is proven in a program that has a
typed entry of its own. `fib` takes 4.5 ms instead of 1.4 ms and its module has 30,088 bytes instead of 4,241.

The tests did not notice, because they ask for the proofs of the program as it is written.

## Implementation Plan

- `src/ir/functions/proven-types.ts`: a module that only passes values may also use what the host's entry is written
  with: `+` and `!`, the Boolean and `void` types, and an export by name. None of them can change an object or a
  built-in. An operator that runs `valueOf` of an object runs code of the file the flow has in sight, as the call of
  `Number` in the same place already does.
- What such a module imports it may only call. An imported object that it passes back to a function of the file, or
  exports, can be changed there, and the flow of the file does not see that. #9065 let it pass; #9018 hid that.
- `tests/issue-9065-proven-types.test.ts` asks for the proofs of the program that the compiler makes (`typesAreHints`).

Acceptance: the tests of #9065 pass on that program and fail without the change; an entry that answers a Boolean is
covered. Quality: one list, no second rule for the entry.

## Result

Best of 9 runs, WasmGC, wasm-opt O3, 4-core cloud machine, 2026-12-25:

| `fib(27)` behind a typed entry | time | module |
| --- | --- | --- |
| before | 4.5 ms | 30,088 B |
| after | 1.4 ms | 4,241 B |

A program of one file is not affected.

## Review

An independent review found three programs with a wrong answer in the first version: an imported object handed back to a
function of its file, the same through a module between the two, and a namespace exported by name. It also found that
`++` was let in with `+`. All four are fixed, the three programs are tests.
