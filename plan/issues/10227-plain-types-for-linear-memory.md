---
id: 10227
title: "Optimized programs for linear memory have plain function types again"
status: done
created: 2026-12-28
completed: 2026-12-28
priority: high
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: compiler
language_feature: compiler-internals
goal: correctness
related: [9357, 10178]
---
# #10227 — Optimized programs for linear memory have plain function types again

## Problem

`js2 app.js --native` ends with "native programs do not support garbage collected types" since #10178. That change lets
wasm-opt take a program for a closed world, and it then writes all types of the module as one recursion group. Such a
group belongs to garbage collection, also where it only holds function types: the native build refuses it, and so does
every engine without garbage collection.

## Implementation Plan

A module for linear memory has no objects, so a closed world brings it nothing. `ownsItsTypes` in `src/compiler.ts`
says no for target `linear`, and so does the benchmark compiler (`src/benchmarks/prepared-compile.ts`).

## Acceptance criteria

- An optimized program for linear memory is one that `decodeModule` of the native build reads.
- WasmGC programs stay as they are.
- Code quality: the condition has a name and one place in the compiler.

## Result (2026-12-28)

`js2 --native` builds a small program and Octane's Richards again, and both run. `tests/issue-10227` fails without the
change. WasmGC takes the same way as before.

## Native benchmark verification (2026-12-28)

The published snapshot from `4b3deb2f96` predates the fix. Acorn and 23 of 24 native microbenchmarks reported
"garbage collected types". At `8b26bc7835` on macOS arm64, the native parser counted the same 422 statements as
JavaScript in all nine fresh runs over Acorn 8.16.0 and completed 11 warm samples. All 24 native microbenchmarks
returned matching results. These local runs check correctness only. The website takes timings from CI.

The native executable tests in `tests/issue-10056-benchmark-targets.test.ts` now require wasm-opt to run at the
published levels, 3 for text input and 4 for microbenchmarks, before they build and run each program.

## Publishing the fixed Native results

Six successive refresh runners shut down during Octane before the required programs could run, including
[run 52240810289](https://github.com/loopdive/js2/actions/runs/52240810289). A shell fallback cannot run once
the machine is gone.

The refresh now pins one revision for both jobs. Octane runs on its own runner. The next job takes a successful
download only for that revision, or keeps the previously published Octane file with its own date and commit when
the run or download was interrupted. Manual runs can select `reuse_octane` for immediate recovery. Acorn and
the other required measurements still need a complete validated snapshot before the existing queue gate and
Pages deployment. Cancelling the workflow stops promotion.

The workflow tests exercise a skipped or failed download, a mismatched revision, and a fresh matching run.
The optimized text-input test reproduces the original Native failure with the old closed-world setting.

All 132 tests in six suites passed locally (benchmark lifecycle, queue gate, promotion, npm promotion, Native
targets and optimized linear types). The promotion fixtures now supply the WASI imports, create the competing
Git ref before the hook runs, and explicitly simulate an untimed package now that react-dom has timings.
