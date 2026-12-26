---
id: 7756
title: "Share the cold receiver dispatch for ordinary property reads in Prepared Standalone"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-03
updated: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: ir-full-coverage
related: [3673, 7721, 7740]
loc-budget-allow:
  - src/ir/program-source.ts
---

# Share the cold receiver dispatch for ordinary property reads

A constant-key read in a program with several admitted receiver kinds can use one realm Get after selecting its lookup base. Choosing the base emits a fresh tree of primitive classifications, prototype reads and nullish throws at each such site. On Acorn this repeats a mostly cold operation inside the hot parser functions.

## Measured scope

On 2026-12-03, the pinned Acorn 8.16.0 ES2025 self-parse compiler output (Standalone Required IR, raw artifact `ccd732a6…`) contained **3,663** copies of one decision tree after renaming temporaries and parameterizing two key-specific error messages. These copies had 534 distinct pairs of messages. In all 3,663 occurrences the ten local temporaries were private to that expression.

A diagnostic moved the cold arm into one function and kept the ordinary-receiver path in place. Both sides were assembled from the same raw module text, retained zero imports and passed the same 23 complete reference AST comparisons. The Wasm **code section** fell from 4,845,731 to 4,341,689 bytes (504,042 bytes, 10.40%). The full reassembled file fell by 503,936 bytes. These sizes describe matched reassemblies. The original compiler's custom sections differ.

On Apple M4 / Node 25.9.0, seven warmups and 31 paired self-parses per order yielded raw control/candidate warm medians of 220.21/214.74 ms and 211.37/206.43 ms. Median paired elapsed time fell 2.78% with 37/62 wins under concurrent work. First parse was 3,887/3,440 ms and 4,006/3,792 ms. Shared harness setup took 866/792 ms. These are exploratory timings before O4. The backend replay did not rebuild the TypeScript compiler or measure frontend compile time.

## Implementation and verification

Share the decision using the program's existing receiver-kind and prototype facts. Keep the ordinary path short and preserve the original receiver supplied to a getter. Keep property-specific nullish TypeErrors, wrapper-prototype changes, string virtual properties and per-kind refusal behavior. Only request resources supported by that program. Apply the optimization to qualified constant-key reads independent of property names.

Verify primitive and ordinary receivers including accessors, nullish error messages and special string keys. Compare unchanged JS-host and direct outputs, and replay the pinned raw and O4 artifacts. Separate the JS-to-Wasm build, O4, harness setup, engine initialization, first parse and warm parse. Include the same-edition direct and V8 references in production comparisons.

The reproducible physical experiment and controls are under `.tmp/dec03-property-base-outline/` in Session B's integration worktree.

## Optimized physical experiment

Binaryen O4 produced 8,389,953 control bytes and 7,720,372 candidate bytes, a reduction of 669,581 bytes (7.98%). Both optimized binaries independently passed all 23 AST comparisons and had zero imports. With the full ES5 run active, the two rotating orders yielded the following median warm time in milliseconds.

| Self-parse | Forward | Reverse |
|---|---:|---:|
| Unchanged Acorn on V8 | 4.63 | 4.28 |
| Old direct Standalone, ES2025 | 82.67 | 81.64 |
| Matched reassembled Standalone IR | 217.73 | 210.26 |
| Same IR with shared cold arm | 208.10 | 204.70 |

Paired wall time fell 3.21% (45/62). Paired process CPU fell 2.07% (39/62). Shared harness setup took 287/247 ms. The candidate's first parse took 1,956/1,600 ms, module compilation 34.45/19.31 ms and instantiation plus initialization 67.82/58.59 ms. Offline O4 took 185.23 s for the control and 160.70 s for the candidate in single builds under concurrent work. The native compiler timing requires a separate compiler-generated comparison.

An independently instrumented raw artifact counted 4,843,503 ordinary arms and 212,347 cold arms per warm parse; two consecutive parses agreed. All 3,663 sites together took the ordinary arm 95.80% of the time on this input. The counts come from a separate binary to keep counters out of timed code.

## Full compiler measurement, 2026-12-03

The integrated Required Prepared compiler emits one shared receiver helper with 3,663 direct call sites on the original Acorn 8.16.0 corpus driver. Its raw module shrank from 7,241,870 to 6,706,195 bytes. After Binaryen O4, the candidate was 7,605,691 bytes versus 8,289,914 for the predecessor (684,223 fewer bytes, 8.25%). Raw and O4 each matched 23/23 reference ASTs with zero host imports. The raw report contains zero abort bodies. The standalone compiler took 382.13 s and offline O4 took a further 188.01 s under concurrent work.

| Warm self-parse of the same 230,975 bytes, ES2025 | Forward median | Reverse median |
|---|---:|---:|
| Original JavaScript on V8 | 4.24 ms | 4.28 ms |
| Old direct Standalone Wasm | 83.01 ms | 97.55 ms |
| IR predecessor, both scanners | 226.58 ms | 265.01 ms |
| IR with shared receiver helper | 214.87 ms | 258.87 ms |

On Apple M4 with Node 25.9.0, two opposite rotating orders with seven warmups and 31 timed invocations per lane gave a 4.86% paired median wall-time reduction (43/62 pairs) and 7.11% paired median process CPU reduction (40/62). Shared harness setup took 215.63/267.39 ms. Engine compilation for the candidate took 18.15/25.85 ms, initialization took 54.44/61.61 ms, and the first parse took 1,665/1,607 ms. The two orders ran under concurrent compiler and ES5 testing load.

Original Test262 differential on 33 source files across editions preserved each verdict and error signature (21 passes, 4 runtime failures, 8 compile errors), including 20/26 ES5 passes. Twenty-five produced a different binary size. Old direct and JS-host byte controls matched in all 33 pairs per lane. This comparison measures the integrated Acorn stack. The projection based on clean upstream has separate prerequisite and feature commits.


### Current-main review stack

The starting revision `31c2f92e5ec7` lacks the one-Get join and the ordinary
carrier predicate. Commit `cfd239b6e21` ports that prerequisite. The second
commit adds the shared selector and records demand per successfully lowered
function. The producer consults only the retained functions, so it can
allocate the derived helper without another instruction traversal. The
`program-source.ts` allowance covers the 16 lines needed to supply the
entry identity and register the demanded function with its derived provenance.

Five matched Required Prepared programs preserved their execution result
across each step, with zero imports and zero abort bodies. The multi-key
wrapper test emitted one shared function and six call sites. It shrank from
78,120 bytes on clean main to 78,017 with the one-Get prerequisite and 77,446
with sharing. A single-site Object.prototype test grew by 79 bytes from the
prerequisite. Three programs outside the selection kept identical bytes
across the sharing step. Six JS-host and direct Standalone controls also
matched clean main byte for byte. The dedicated tests check receiver identity, live
prototype replacement, exact nullish messages, cold-only message reads,
String length and index exclusions, and omission of the helper for a proven
ordinary receiver.

The clean stack preserves the older String index refusals and operates on the
carrier kinds current main admits. The larger Session B stack also covers
BigInt and String indexing. The pinned full Acorn timings above describe that
integration stack. The actual full Acorn compile on the clean projection
refused the `TokenType` module binding before emitting Wasm. That storage
work is in PR #7789.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7947 (`d4657a0312`, 2026-12-07).
