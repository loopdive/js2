---
id: 10178
title: "Object fields that nothing reads leave the module: wasm-opt sees a whole program as closed"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: codegen
language_feature: objects
goal: npm-library-support
sprint: current
---

# #10178 — Object fields that nothing reads leave the module

## Problem

Octane's Splay makes a tree of objects per call, and its garbage collection takes 59 % of the time. Each leaf has a field
`array` and a field `string` that the program writes and never reads. js2 keeps both, with all that they hold.

wasm-opt can drop such a field (its passes for global types), but only runs these passes under `--closed-world`: with the
word of the caller that nothing outside the module looks into its types. js2 never gave it.

## Implementation Plan

- **When it is true.** Two js2 modules share objects if they have the same types (#2527). They get objects of each other
  when they are linked: a program beside its compiled library (`libraryModule`, #9862), beside the RegExp engine
  (`regExpModule`, #9737), or with a runtime of its own (`runtimeRecGroupFingerprint`). Every other program is one module.
  JavaScript, WASI and the DOM only hold references and hand them back, which closed world allows.
- **Where.** `OptimizeOptions.isWholeProgram` in `src/optimize.ts`, off unless a caller says so. `applyOptimize`
  (`src/compiler.ts`) and the benchmark compiler say so. A library is optimized through `optimizedLibrary`, which does not.
- **Reuse.** `OptimizerRun` carries the option for both ways to run Binaryen. The five pairs of "remember a setting, set
  it, put it back" around the in-process Binaryen become `withBinaryenSettings`.
- **Acceptance.** Same output with and without the optimizer on the differential corpus and a test262 sample; linked
  programs keep their types; no part of Octane slower; no second place that decides what a whole program is.

## Result

Milliseconds per run of Octane, WasmGC, Node 22, 2026-12-27, main aa6d19906a, `-O3`, minimum of interleaved runs:

| part          | main  | this  |
| ------------- | ----- | ----- |
| richards      | 0.088 | 0.090 |
| deltablue     | 0.202 | 0.197 |
| raytrace      | 0.757 | 0.752 |
| crypto        | 4.96  | 4.86  |
| navier-stokes | 5.86  | 5.61  |
| splay         | 0.931 | 0.353 |
| regexp        | 55.5  | 53.3  |
| earley-boyer  | 59.3  | 58.0  |

Only Splay's difference is beyond the noise. The size changes by -2.5 % to +1.2 %, the time of wasm-opt by -22 % to -4 %.

Checked: the differential corpus (120 of 120 programs, with and without the optimizer), 321 test262 tests compiled
through the optimizer (all pass), and the tests of the optimizer. Without the condition in `applyOptimize`, a program
beside its library fails with "illegal cast" (`tests/issue-9862`), and one beside the RegExp engine with "function
signature mismatch" (`tests/issue-9737`).
