---
id: 8085
title: "Share the realm default allocation for primitive constructor prototypes"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [8084, 8080]
assignee: "ttraenkler/codex"
---

## Problem

The ordinary construction expansion reads the prototype once but emits the same default allocation for each primitive kind. Those cold copies increase code size even when every prototype is an object. In a 16 December 2026 ARM64 comparison with the guarded factory from plan 8084, grouping the primitive cases reduced Acorn's optimized module from 2,932,403 to 2,930,227 bytes and the observed startNodeAt machine code from 9,336 to 3,560 bytes. The paired change in warm parse time was +0.13% across ten groups. This is a size improvement.

## Implementation Plan

1. In `src/ir/program/dynamic-function-operations.ts`, reuse the existing kind split to emit one realm default allocation for all primitive prototypes. Dispatch the remaining object kinds through the existing kind chain. Preserve evaluation order, refusal for unsupported objects, new-target publication and replacement returns.
2. In `src/backend/wasmgc/program/record-construction.ts`, prove which branch the ordinary prototype and the known undefined constructor result select. Use a single evaluator for the authenticated predicates, disjunction, negation and private temporaries. Check the selected path up to the exact allocation. Reject a skipped write to any later operand or a change to the result receiver.
3. Extend `tests/issue-8084-guarded-record-construction.test.ts` at the existing pre-specialization seam. Count allocation sites, force primitive misses and recovery, mutate branches and disjunctions, and check both fresh and aliasing temporaries. Compare the raw and optimized standalone binaries on AST, API and tokens. Check mutations, identical JS-host output and selected test262 outcomes against the parent.
4. Measure the complete warm parse alongside native V8 and historical direct Wasm. Separate compiler, optimizer, harness, module, initialization, first parse, retained memory and code size.

Quality criterion. Keep the existing guarded factory and ordinary fallback. The two known-value proofs must share their instruction interpreter. No second per-kind generator, new runtime helper, application names or ungated assumptions about descriptors.

## Result on 2026-12-16

The primitive split now emits one default allocation at the test factory. The ordinary-object arm keeps the live prototype and the existing constructor call. Unknown predicates, mismatched reloads, overwritten operands or a different result receiver prevent specialization. A shared proof replaces the separate prototype and result walkers.

Acorn 8.16.0 parsed its own unmodified ECMAScript 2025 module on Node 25.9.0, ARM64. The parent at `5688d3531508d` has the same compiler and tests as `2922f63d2eb02`. Both IR variants use the full Prepared standalone path. The before/after O4 SHA-256 values were `31fadda0928bc62edf81fe60018b00e0c7379ce6ce1c53d610e61cdc75b01e63` and `fe08f90f1e5c457b49793d36b00358227073db1ecf4959104db8d6e40440c19f`. They match the earlier experiment byte for byte.

| Variant | Compiler | O4 | Harness | Read | Module load | Init | Cold parse | Warm parse | Wasm bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 33,674 | 31,127 | 33.94 | 1.59 | 10.27 | 23.53 | 136.62 | 24.14 | 2,932,403 |
| Shared default | 31,564 | 32,238 | 34.12 | 2.13 | 10.37 | 22.72 | 137.06 | 24.01 | 2,930,227 |
| Historical direct | — | — | 33.95 | 4.60 | 7.80 | 28.30 | 297.81 | 73.43 | 2,925,509 |
| Native V8 | — | — | 34.23 | 0.46 | 2.33 | 0.07 | 18.03 | 4.21 | — |

Times are milliseconds. Compiler and optimizer times are single builds. Binaryen omitted its unsupported flatten pass for standardized try_table. Direct Wasm was prebuilt. Native load measures JS loading. Ten fresh processes rotated ordering and direction with 20 warmups and 15 paired blocks per process. Other tests ran concurrently. The byte-identical main control took 24.19 ms. The candidate was 0.10% faster in paired medians with six wins out of ten. The previous series was 0.13% slower. No warm speedup is established. The module saves 2,176 bytes. Both retain 6,283,929 bytes per AST. Allocations per parse were 10,960,368 and 10,957,463 bytes.

The separate counter replay retained 23,046 guarded constructions from startNode and 9,422 from startNodeAt. Before and after O4 the parser matched 23 ASTs and two API cases without imports or abort bodies. The 49 mutation cases matched the V8 oracle. All 20 extra prototype outcomes matched main, including an unsupported BigInt literal and three known aborts for function prototypes, proxies and nested bound functions. Six focused suites passed 45 tests. All 26 JS-host artifacts matched byte for byte. The 320 selected standalone test262 verdicts, diagnostics and path checks matched main, with 102 passes, 42 failures and 176 compile errors. This sample does not cover full editions.

Parser and tokenizer each matched 41,890 tokens including EOF and rejected four deliberately corrupted expectations in both raw and optimized builds. The ARM64 recheck measured 3,096 to 2,672 bytes in startNode, 9,336 to 3,560 in startNodeAt and 13,776 to 13,340 in Node. The shared helper retained 788 bytes. The counts are static. Native V8 emitted 864, 884 and 912 bytes for the three source functions.

Independent review found an ill-typed alias test. It now redirects a real anyref result store and reload onto the callee and the last argument in separate cases. A third case changes only the returned receiver. The reviewer rechecked those changes and approved the result.
