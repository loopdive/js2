---
id: 8031
title: "Reuse a checked receiver and property map over consecutive conditions"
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
related: [7981, 8017, 8026, 8028, 8030]
assignee: "ttraenkler/codex"
---

# Reuse a checked receiver and property map over consecutive conditions

## Evidence

On 16 December, a diagnostic on the combined standalone Prepared builds for plans 8029 and 8030 (O4 SHA-256 `f32b2269f4459c3bd801fdb4f9f55968e6e149a5778c146b54e1ff17fb5e9830`) counted 162,340 tests of a live field reached from the same receiver slot in two straight-line regions. On three complete self-parses of unmodified Acorn 8.16.0 the two groups entered 32,468 times each. No condition was true. A diagnostic rewrite of this artifact shared the current root and checked map, testing every requested own data cell. It reached the checked false path on all 64,936 group entries and added 552 bytes. The full parse passed 23 AST and two API cases and measured 30.33 ms vs 30.66 ms, 71.28 ms direct and 3.94 ms native JS. The median paired change was −1.16% across six rotated groups. This measured one artifact before integration and cannot establish general legality or the outcome on current main.

## Implementation Plan

1. Recognize adjacent, terminal one-sided conditions on two or more literal properties of the same stable method or argument slot in the Prepared WasmGC receiver pass (`src/backend/wasmgc/program/receiver-layout.ts` and `src/backend/wasmgc/program/chained-field-tests.ts`). Match exact operands, one use of each intermediate result and a return independent of skipped assignments. Restrict initial eligibility to the function body. Exclude live-out stores, partial or ambiguous matches and observable operations between the tests.
2. Share a pure layout check with the existing literal readers in `src/backend/wasmgc/program/literal-field-tests.ts`. Read a bound cell only while live and test the current child, realm, property map, exact keys, own data flags and live values. On definite false for every condition take the original return. On any uncertainty leave the original code in control with unchanged branch depths, ordering and diagnostic operands. Do not retain assumptions over calls.
3. Prove activation and fallback with emitted-module tests in `tests/issue-8031-chained-field-guards.test.ts`. Include prototype changes, colliding keys, deletion and reinsertion, null, accessors, re-entry and exceptions. Compare the full parse with native JS and historical direct Wasm, measure footprint separately, check ASTs, tokens, API, mutations and JS-environment output. Check representative test262 verdicts and disclose the scope.

## Result on 16 December 2026

The regular standalone Prepared WasmGC compiler can now guard two to four consecutive one-sided field tests as one region. It reuses a stable receiver or argument slot, the live child and its checked map. Each key must resolve to its exact, current own data cell and each payload must be null or a boxed false. Every miss leaves the untouched tests in control, before the first observable Get. No accessor, callback, user conversion or store can run in the preflight. The terminal return cannot depend on skipped local writes. No source names, parser inputs or version-specific keys enter the compiler.

### Full parse and cost

Baseline `77396c288b21d`, Node 25.9.0, unchanged Acorn 8.16.0 parsing its 230,975-byte distribution as an ECMAScript 2025 module. Six rotated forward/reverse process groups, 20 warmups and 15 paired blocks per process. Warm figures are medians of process medians. Compilation and O4 are single build observations. The same baseline bytes ran twice per group. Timings are in milliseconds. The direct lane reuses an archived module. The JS load column includes loading the native JS parser.

| Lane | Compiler | O4 | Harness | Read/hash | Load or module compile | Init | Cold parse | Warm parse | Warm CPU | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 31611 | 32636 | 31.78 | 1.51 | 9.60 | 20.90 | 124.34 | 30.486 | 30.493 | 2,976,710 |
| Shared guard | 35454 | 32223 | 32.92 | 5.04 | 9.53 | 20.77 | 127.29 | 30.520 | 30.521 | 2,977,812 |
| Numeric change alone (8030) | 44369 | 31155 | 31.55 | 5.95 | 9.46 | 20.68 | 109.25 | 30.586 | 30.567 | 2,914,843 |
| Direct Wasm | — | — | 32.10 | 7.06 | 6.98 | 23.87 | 254.86 | 70.308 | 69.996 | 2,925,509 |
| Native JS on V8 | — | — | 31.95 | 0.86 | 2.17 | 0.05 | 16.70 | 4.391 | 4.374 | — |

The duplicate main control measured 30.437 ms. The paired guard change was +0.011% against the two controls, spanning −1.93% to +0.53%. No warm improvement is established. The O4 module grew 1,102 bytes. Median allocation per parse went from 10,955,463 to 10,959,234 bytes and retained heap per AST from 6,283,935 to 6,283,936 bytes in separate heap runs. The O4 SHA-256 values were `de5b657b12412a477c477291c3b5e3e302c3e6f51533214b38fb1c587eb64486` and `a5dd24bb1f1d4c7b473865490b3701d20e206cae98fdec2d53d49016a763ba73`. The final refactor produced byte-identical raw Wasm.

Counters in separate instrumented modules showed 341,335 → 178,995 calls to `__test_literal_field` per parse. All 97,404 from Node and 64,936 from finishNodeAt disappeared. The helper's fallback count stayed at 17,388. Individual field checks still run inline. ARM64 TurboFan code grew from 12,892 to 13,228 bytes in Node and from 7,396 to 7,856 bytes in finishNodeAt, compared with 912 and 572 bytes for native JS. Static load sites rose from 1,045 to 1,074 and 602 to 643 respectively. Retaining the general continuation has a cost. The next experiment can bind live child cells for the entire region and remove repeated hashing and key checks. It must detect child replacement, cell retirement and accessor changes without holding obsolete objects alive.

### Correctness

- The baseline and candidate each matched 23 complete ASTs and both public API cases before and after O4. No Wasm imports or aborted bodies. Candidate raw and O4 token runs matched all 41,890 entries in each of the parser and tokenizer streams, including EOF and 15 regular expressions. Each stream rejected four deliberate mutations in both builds.
- All nine focused tests passed with Prepared validation. The new test ensures the optimized path is reached and checks misses, reassignment, deletion, prototype reads, key collisions, re-entry and exceptions against Node. In 26 JS-environment comparisons, 15 binaries were byte-identical and 11 refusals matched.
- All 142 scoped test262 outcomes matched, including path verification, whether execution reached the test, diagnostics and recorded binary lengths. The scope was property accessors, if statements, getPrototypeOf, isPrototypeOf and three staging cases with nested member conditions. Both runs exited nonzero with the same 19 compilation errors and six execution failures. Of the 117 passes, 76 had verified IR execution and 41 had no verified IR execution. This is a scoped regression comparison only.

### Composition with guarded forwarding and numeric conversions

A separate experiment built the source changes from [guarded forwarding](https://github.com/loopdive/js2/pull/8108) at `4f6bad6031dc2` and [numeric conversions](https://github.com/loopdive/js2/pull/8109) at `95fd484303392` together on the same `77396c288b21d` baseline. Both source combinations passed 23/23 ASTs and 2/2 API cases raw and optimized. The three-change O4 SHA-256 was `6f81c1c522a685fb294b3044fed8229a4a91024cc386cdb4a5d4587766eaca6e`. All lanes below ran in the same six new groups.

| Lane | Compiler | O4 | Harness | Read/hash | Load or module compile | Init | Cold parse | Warm parse | Warm CPU | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 31611 | 32636 | 32.92 | 5.96 | 9.90 | 21.79 | 131.46 | 31.137 | 31.139 | 2,976,710 |
| Forwarding and numeric conversions | 30938 | 29935 | 32.52 | 1.54 | 9.79 | 21.62 | 113.89 | 30.413 | 30.420 | 2,916,050 |
| Both plus shared guard | 30037 | 29908 | 31.72 | 5.10 | 9.78 | 21.25 | 112.41 | 30.055 | 30.065 | 2,917,148 |
| Direct Wasm | — | — | 32.23 | 4.44 | 7.21 | 24.28 | 264.73 | 71.540 | 71.321 | 2,925,509 |
| Native JS on V8 | — | — | 32.34 | 0.97 | 2.29 | 0.06 | 16.77 | 3.991 | 3.996 | — |

The three changes together took 2.90% less paired wall time than main and saved 59,562 O4 bytes. Throughput was 0.133× native JS. The guard alone on top of the other two changes measured −1.00% against their two identical controls, with a decrease in all six groups (−3.02% to −0.01%). The duplicate control measured 30.224 ms and differed by −0.25% paired, with one group at −3.18%. That variability and the neutral independent run limit attribution to the guard. The combination is worth keeping under measurement. Heap usage remained flat at 10,955,556 bytes allocated per parse and 6,283,928 retained per AST, versus 10,957,712 and 6,283,935 on main. Native JS used 6,039,191 and 3,749,414 bytes respectively.

V8's `AccessInfoFactory::ComputeDataFieldAccessInfo` obtains field position and representation together. `PropertyAccessBuilder::BuildLoadDataField` consumes those facts and `LoadElimination::ReduceCheckMaps` removes a map check already proven by the incoming effect state. Our ordinary hash table does not encode that guarantee. Treating equal capacities as equivalent layouts would be unsafe.

The combined compiler also matched both token streams before and after O4 and rejected four mutations per stream. Three dedicated CPU profiles of the combined O4 module collected 19,920 samples across 144 warm parses. Self samples in `__get_with_property_read_base` (1,410), `__ordinary_object_findOwn` (1,268) and `js.object.get` (707) account for 17.0% together. These samples exclude time credited to their callees. They motivate addressing the object representation and dispatch across call boundaries. They do not predict the savings of removing calls.
