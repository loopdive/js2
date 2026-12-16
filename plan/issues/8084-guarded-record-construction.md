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

## Result on 2026-12-16

The production pass accepts a terminal ordinary construction only. It shares one checked helper per verified bridge and caches both successful and failed normal-return proofs. It calls the original body with the live environment and freshly allocated receiver. There is no constructor-body cloning. The first possible observable action commits the fast path. All misses occur before that point and use the previously evaluated operands.

Acorn 8.16.0 parsed its unmodified 230,975-byte module under Node 25.9.0, ECMAScript 2025, against main `e28f2e19842a3`. Ten fresh processes rotated order and alternated direction, with 20 warmups and 15 paired blocks per process. Each block included a byte-identical duplicate of main. The median of within-process paired changes against the two controls was −3.88% (10/10 faster, range −6.16% to −3.01%). Medians below are milliseconds. Compiler and Binaryen entries are single builds, not a compiler speed comparison. Binaryen omitted its unsupported flatten pass for standardized try_table. Direct Wasm was prebuilt. The V8 load column measures JS loading.

| Variant | Compile | O4 | Harness | Read | Load | Init | Cold parse | Warm parse | Wasm bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 36,995 | 42,066 | 33.08 | 1.56 | 9.92 | 21.87 | 120.68 | 24.32 | 2,883,832 |
| Guarded | 32,389 | 29,428 | 32.76 | 1.55 | 9.86 | 21.96 | 117.16 | 23.30 | 2,884,310 |
| Direct | — | — | 33.13 | 1.60 | 7.30 | 25.74 | 274.62 | 71.76 | 2,925,509 |
| Native V8 | — | — | 34.03 | 0.39 | 2.29 | 0.06 | 17.11 | 4.01 | — |

The optimized module grew by 478 bytes. Allocated bytes per parse were 10,957,436 on main and 10,960,237 with the guard. Retained bytes per AST were 6,283,931 and 6,283,932. There is no measured memory win. A separate instrumented replay counted 32,468 hits, eliminating 32,468 generic reads and 32,468 general constructibility calls. All 32,468 source constructor invocations remained. The active startNode Wasm body grew from 491 to 510 bytes. Its sampled TurboFan version grew from 3,060 to 9,576 bytes, including six expanded allocations on a fallback unused in the replay. Static growth and warm time are distinct results.

Both raw and optimized binaries passed 23 AST comparisons and two API cases without imports or abort bodies. The parser and tokenizer each matched 41,890 tokens including EOF and rejected four corruptions in both binaries. The final compiler produced byte-identical Acorn binaries to the measured candidate. Its O4 SHA-256 is `97ed0bf88660e73f031fd0dcbc03affc0bf51bb599a320a96328bd714bdba0f8`.

The focused test covers recovery at one site and rejection of changed instructions and aliases. Eleven adjacent suites passed 194 tests. All 49 mutation cases matched V8. The 320-case standalone test262 selection had identical verdicts, diagnostics and paths including 102 passes, 42 failures and 176 compile errors already on main. This selection is not a full edition run. The 26 JS-host artifacts were byte-identical.
