---
id: 8084
title: "Guard ordinary construction at the point where all operands are available"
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
related: [7983, 8048, 8080]
assignee: "ttraenkler/codex"
---

## Problem

The standalone expansion of an ordinary construction knows the constructor entry only after a general prototype read and a chain of kind tests. On 16 December, the initial whole-chain experiment on 290ed0dffa114 removed 41,095 generic reads in an Acorn self-parse. The paired median improved by 5.91% across eight groups against duplicate controls. The optimized module grew by 1,218 bytes. This was an exploratory measurement. The production version needs to prove the precise instructions it skips and be measured separately on merged main.

## Implementation Plan

1. In `src/backend/wasmgc/program/native-realm.ts` and `src/backend/wasmgc/program/receiver-layout-bodies.ts` bind the actual realm predicate slots. In `src/backend/wasmgc/program/compact-record-sites.ts` and `src/backend/wasmgc/program/compact-records.ts` retain the candidates and factory index as cost hints only.
2. In `src/backend/wasmgc/program/record-construction.ts` verify the complete ordinary creation sequence, the private guarded bridge and explicit undefined exits. Use the evaluated closure after all arguments. Share a checked helper across compatible sites. Reject uncertain control flow, boxed result replacements, noncanonical instructions and observable new-target publication.
3. Reuse the live property checks from `src/backend/wasmgc/program/literal-field-tests.ts`, the target guard from `src/backend/wasmgc/program/receiver-arguments.ts` and the constructor flag from `src/runtime/wasmgc/values/builtin-function-bodies.ts`. Check the actual realm, closure, own data property and current prototype before allocating. A miss runs the original expansion with the same locals. A hit calls the original body once with the fresh receiver.
4. Test volatile bindings, evaluation order, prototype replacement, inherited writes, abrupt completion, replacement returns, a cold miss and recovery. Verify admission and JS-host stability, selected test262 verdicts, Acorn ASTs, public API and tokens before and after O4. Compare the full warm parse to an identical control, direct Wasm and native V8. Report compiler, optimizer, harness, module, initialization, cold parse, memory and size independently.

Quality criterion. The descriptor and value load must use the existing live-field probe. Emit at most one helper per verified bridge, keep all ordinary fallback code in place and avoid duplicating the source constructor body.

## Result on 2026-12-16

The production pass accepts a terminal ordinary construction only. It shares a checked helper per verified bridge and caches both successful and failed normal-return proofs. It calls the original body with the live environment and freshly allocated receiver. There is no constructor-body cloning. All misses occur before allocation and reuse the previously evaluated operands. A single value join returns the receiver on success. A body exception propagates directly.

Acorn 8.16.0 parsed its unmodified 230,975-byte module under Node 25.9.0, ECMAScript 2025, against main `c8e9b1767bda1`. Ten fresh processes rotated order and alternated direction, with 20 warmups and 15 paired blocks per process. Each block included a byte-identical duplicate of main. The median of within-process paired changes against the two controls was -4.01% (10/10 faster, range -5.69% to -2.59%). The second main control took 24.64 ms warm. The table shows separate medians in milliseconds. Compiler and Binaryen entries are single builds under concurrent load. Binaryen omitted its unsupported flatten pass for standardized try_table. Direct Wasm was prebuilt. The V8 load column measures JS loading.

| Variant | Compile | O4 | Harness | Read | Load | Init | Cold parse | Warm parse | Wasm bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 67,762 | 30,720 | 32.86 | 1.55 | 10.01 | 22.31 | 130.02 | 24.45 | 2,931,928 |
| Guarded | 43,196 | 46,208 | 33.31 | 1.60 | 10.07 | 22.13 | 128.76 | 23.57 | 2,932,403 |
| Direct | — | — | 33.98 | 1.57 | 7.55 | 25.45 | 301.63 | 72.90 | 2,925,509 |
| Native V8 | — | — | 34.14 | 0.41 | 2.36 | 0.06 | 17.55 | 4.02 | — |

The O4 size change was +475 bytes. Allocated bytes per parse were 10,957,392 on main and 10,959,164 with the guard. Retained bytes per AST were 6,283,931 and 6,283,931. A separate instrumented replay counted 32,468 hits and the same number of original constructor-body calls. The active startNode ARM64 body measured 3,064 bytes on main and 3,096 in this change. For startNodeAt the figures were 9,320 and 9,336 bytes.

An earlier controlled comparison on `e28f2e19842a3` explains the value join. Compared to an early return, it reduced the optimized startNode Wasm body from 510 to 509 bytes and the observed TurboFan output from 9,576 to 3,088 bytes. Six expanded allocations on a cold fallback became calls again. The paired warm change was −0.11% with four wins in eight groups. This is a code size result only.

Raw and optimized binaries passed 23 AST comparisons and two API cases without imports or abort bodies. Their O4 SHA-256 values were `52d9566a7d859b2c12e0d4d869f603b0021ec33a899e5243349b3ca5a3a17c6b` on main and `31fadda0928bc62edf81fe60018b00e0c7379ce6ce1c53d610e61cdc75b01e63` here. Parser and tokenizer each matched 41,890 tokens including EOF and rejected four corruptions in both modes. All 49 constructor mutation cases matched V8. The focused regression checks aliasing, preservation of effects, an abrupt inherited setter and recovery at the same site. Eleven related suites passed 194 tests during development. A 320-case standalone test262 selection had identical verdicts, diagnostics and paths including 102 passes, 42 failures and 176 compile errors already on main. This selection is not a full edition run. All 26 JS-host artifacts were byte-identical.
