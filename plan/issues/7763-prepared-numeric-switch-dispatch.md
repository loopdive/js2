---
id: 7763
title: "Select dense numeric switch cases once on the Prepared carrier"
status: done
completed: 2026-12-03
sprint: current
created: 2026-12-03
updated: 2026-12-03
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
goal: ir-full-coverage
depends_on: []
---

# Select dense numeric switch cases once on the Prepared carrier

On 3 December the integrated standalone WasmGC build of Acorn 8.16.0 performed 245,232 number unboxes of the same physical local in `getTokenFromCode` per warm self-parse. The generated function compared a dynamic value to successive literal cases before reaching its jump table. Two successive parses of the pinned 230,975-byte source agreed on every measured site count.

## Implementation Plan

Use the existing Wasm switch table when every case has an integer literal and the table spans at most 128 entries. In `switch-dispatch.ts`, evaluate the discriminant once, check whether it holds a primitive Number, and check that conversion to a signed 32-bit integer round-trips exactly. Send other inputs to the existing no-match destination using a key outside the range. Share the table range calculation with `lower-generic.ts`.

Verify both signed limits, signed zero, NaN, fractions, non-numbers, duplicate labels, fallthrough, evaluation order and default selection against native JavaScript. Check byte parity on the JS-host and older direct paths. Measure the effect on the entire standalone Acorn parser after verifying the corpus against V8.

## Measurements on 3 December 2026

On the frozen integration build, Acorn 8.16.0 produced identical ASTs to V8 on all 23 inputs before and after the change, with zero Wasm imports. At Binaryen O4 the module shrank from 8,289,914 to 8,287,585 bytes. Three separately instrumented warm self-parses on each build counted 262,933 versus 43,895 calls to the numeric unbox helper in the tokenizer's dispatch function.

Counter-free measurements used Node 25.9.0, the same ES2025 module options, the pinned 230,975-byte Acorn input and 36 alternating ABBA/BAAB blocks across two fresh processes. Median paired elapsed time fell 0.67% and parser-thread CPU time fell 0.62%. Candidate warm medians by process were 188.01 and 183.47 ms, versus 73.74 and 72.10 ms on the old direct path and 4.01 and 4.02 ms on V8. Harness setup took 24.6–28.7 ms. The candidate's offline source compile took 1,128.18 s under concurrent load, followed by 280.10 s of Binaryen optimization. First invocation took 1.27–1.39 s, measured separately from warm parses.

On the clean main base, all nine focused regression tests passed. A separate generated-module control and candidate agreed with the JavaScript oracle on 73 boundary and side-effect cases each. The JS-host and direct-standalone control binaries remained byte-identical. On the four official Test262 files identified directly by their numeric switches, both compilers passed the same switch test, retained the same two early-return-in-try failures, and retained the Annex B compile refusal.
