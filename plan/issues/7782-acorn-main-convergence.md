---
id: 7782
title: "Bring the verified standalone Acorn compiler onto main"
status: in-progress
created: 2026-12-04
updated: 2026-12-04
priority: high
feasibility: hard
reasoning_effort: high
horizon: m
sprint: current
task_type: implementation
area: compiler, ir, dogfood
goal: ir-full-coverage
related: [7684, 7685, 7774]
---

# Compile and measure the pinned Acorn module from main

At upstream commit `53b8df2169fa` on 2026-12-04, required Prepared Standalone
WasmGC compilation of Acorn 8.16.0 stops at the module binding `TokenType`.
An experimental source build parses all 23 inputs with exact AST agreement,
zero imports and zero abort bodies. Its optimized module is 5,659,625 bytes.
Neither its corpus result nor its warm parse time is an upstream measurement.

## Implementation Plan

- Integrate the reviewed module storage, function value, iterator and
  exception changes. Preserve declaration identity and storage across files.
- Exercise the parser, including named captures, Unicode properties and
  BigInt literals, against the pinned JavaScript source with the same options.
- Validate the compiler through its public required Prepared entry point.
  Keep exact field, array, BigInt and RegExp comparisons for all 23 inputs.
- Integrate reviewed WasmGC optimizations after their correctness checks.
  Compare the warm self-parse with the old direct compiler and native V8.
  Report source compilation, module compilation, initialization, harness
  overhead and cold parse separately. Record bytes and the measured revision.

## Acceptance

The compiler checked out from upstream main builds unmodified Acorn through
the standalone IR path and passes the corpus. Record the upstream revision,
artifact digest and paired warm timings. Existing edition and JS-environment
checks must pass on the combined changes.
