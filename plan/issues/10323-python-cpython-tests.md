---
id: 10323
title: "Python AOT: run official CPython runtime and library tests on Wasm and native targets"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [10103, 9928, 10242]
---

## Problem

The standard library survey measures imports and fixed API examples. It has no
count of official CPython test cases. The embedded CPython runtime is written
in C and excludes the upstream test package. The native runner supports
compiled Python and needs separate proof for the complete runtime.

## Implementation Plan

- Use the official Lib/test tree for the CPython release used by the runtime.
  Preserve test bodies, resources, discovery and assertions.
- Run the same tests on WebAssembly and on a real native executable. Distinguish
  the interpreter running on compiled C code from direct Python AOT execution.
- Record actual case outcomes, unsupported modules, skips, failures and timeouts.
  A partial selection or zero tests must never certify the complete suite.
- Exercise the runner with positive and negative controls. Check the original
  modules on both targets and use failures to guide compiler work.

## Result

`pnpm -s run test:cpython` verifies the 2,411 files of CPython 3.14.6 Lib
and uses the release's own discovery, loader and test result class. It
runs each module in a fresh instance or process. The two targets share the
C interpreter and guest files, including unmodified test data. The native
backend now translates the function signature tests in CPython's C call
adapters and supplies the two clocks and random words the interpreter
imports.

First inventory run on macOS ARM64, 10 seconds per module, before increasing
the test process stacks. The Wasm work was split into three shards and the
native work used one. Timings depend on load.

| Target | Modules attempted | All cases passed | Incomplete | Failed | Skipped on import | Import or loader error | Runtime stopped | Timeout |
| ------ | -----------------: | ---------------: | ---------: | -----: | ----------------: | ---------------------: | --------------: | ------: |
| Wasm | 492 | 113 | 149 | 29 | 171 | 8 | 2 | 20 |
| Native | 492 | 114 | 154 | 31 | 171 | 8 | 2 | 12 |

| Target | Discovered in returned suites | Started | Successes | Skip events | Failure events | Error events | Expected failures |
| ------ | -----------------------------: | ------: | --------: | ----------: | -------------: | -----------: | ----------------: |
| Wasm | 27,541 | 24,475 | 21,024 | 3,264 | 26 | 270 | 5 |
| Native | 30,663 | 27,602 | 23,806 | 3,561 | 26 | 393 | 5 |

A missing suite report leaves its number of cases unknown. Events include
subtests and class fixtures. Neither row supplies a denominator for a
whole-suite pass percentage. Both targets use the WASI platform. Sockets,
subprocesses, test-only C modules, read-only files, mmap and SSL account for
many of the outstanding skips and errors.

The five-module check in tests/dogfood/cpython/README.md passed the same
159 cases on both targets, including Python and C implementations of
bisect and heapq. This measures Python interpreted on the compiled C
runtime. Direct Python AOT still refuses the original unittest import
at the module's `__unittest` binding.

After increasing the worker stack and the native test process's soft stack
limit on POSIX, the same five modules plus test_ast and test_functools
returned identical reports on both targets with a 90-second limit. Each
ran 699 cases with 683 successes, 16 skips and no errors or failures.
The command exited 1 as intended. This separate check leaves the initial
inventory measurements above unchanged.
