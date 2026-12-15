---
id: 8008
title: "Reuse native Boolean values and shorten Prepared truth tests"
status: in-progress
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7354, 7732, 7987, 7991, 8007]
assignee: "ttraenkler/codex"
---

# Reuse native Boolean values and shorten Prepared truth tests

## Evidence

On 15 December 2026 the full standalone Prepared Acorn 8.16.0 self-parse with live descriptors (O4 SHA-256 `20f418a26180e0a31d72e5d405ac384b5e6eeb6afda90b64c9d71c83228e1c3c`) returned 422 statements in each of three instrumented warm runs. Of 1,174,433 ToBoolean calls, 744,048 passed Booleans, 199,046 undefined, 103,040 null, 109,618 objects or functions, 11,253 strings and 7,428 small integers. The Boolean arm took 29 arm64 instructions including nine loads in the optimized helper. A Boolean-only observation at 268 of 346 active call sites is no proof about their next execution.

A byte-level trial on that binary moved the Boolean arm before the null test. The complete warm parse took 32.364 ms against 33.095 and 32.812 ms on identical controls. The paired median improved 2.00% across six rotated processes. Moving the string check and simplifying the floating-point comparison at the same time gave 32.365 ms and a paired 2.28% improvement. The controls differed by 0.81%. Both optimized arms improved in every group. Direct Wasm took 70.330 ms and V8 took 3.967 ms. These are exploratory observations. No boxed double or BigInt reached this helper in that run.

## Implementation Plan

1. In `src/runtime/wasmgc/values/primitive-layouts.ts`, reuse the single builder and the existing typed arm. Permit a closed Prepared caller to test the disjoint non-null Boolean carrier immediately and return its actual payload. Let every other value continue through the remaining ECMAScript cases. Keep ordinary output unchanged. Use absolute value greater than zero for doubles in the compact path and eliminate the temporary when unnecessary. Keep wide BigInt distinct from low-word zero.
2. Select the schedule in `src/backend/wasmgc/resources/native-dynamic-values.ts` at the native standalone reservation. Keep a single owner of the instruction sequence and local layout. No compiler flag, source-specific recognition, profiler requirement or duplicated conversion ladder. Review direct Boolean producers for a proof that can remove the entire call without duplicating Session C's syntax analysis.
3. Exercise the emitted path and mixed values in `tests/issue-7354-t-truthiness-null.test.ts`. Check reassignment and false controls, boxed numbers, NaN, signed zeros, empty and nonempty strings, wrappers, objects, null, undefined and BigInts. Compare test262 outcomes across editions and JS-host binaries against the actual parent.
4. Compile unmodified Acorn on the regular path, verify ASTs, both token streams, public APIs and negative controls before and after O4. Compare generated arm64 code with the parent and V8, and measure complete warm and cold parses in paired rotated groups with identical controls, direct Wasm and native V8. Report compiler, optimizer, harness, module, initialization, size and heap separately. Verify composition with live descriptors independently of the earlier byte-level trial.
