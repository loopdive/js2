---
id: 8006
title: "Preserve native key facts across Prepared storage and record access"
status: done
completed: 2026-12-15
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
related: [7735, 7780, 7821, 7983, 7997, 8000, 8003]
assignee: "ttraenkler/codex"
---

# Carry key identity through storage

## Evidence

On 15 December 2026 the full Prepared Acorn 8.16.0 self-parse at [PR 8076](https://github.com/loopdive/js2/pull/8076) head `f9a5a310c66c` ran 1,012,421 ordinary lookups. Of these, 714,307 returned at the validated slot. Three counted warm parses agreed. The installed key of every real entry is a WasmGC string or symbol. Today an immutable `anyref` field forgets that fact, so even an exact hit casts it back into the equality hierarchy. Private sentinels and mapped argument cells also use this storage, with a null key.

Across four separate processes on ARM64 Node 25.9.0, 12.47% of 30,815 CPU samples ended in the fused reader and 8.91% in the ordinary finder. The optimized Wasm SHA-256 was `25b0845c1f9c9fcabbe81ccf369d47386705464d4fef755b5f9498e9b9e436a6`. These shares cover the whole functions. They do not measure the cost of casts.

## Implementation Plan

1. Preserve the immutable canonical key as nullable `eqref` throughout the native Prepared descriptor. Type each producer, including private null sentinels. Keep the compatibility layout and its instructions unchanged.
2. Remove redundant checks on the stored key. Preserve the actual query check, descriptor flags, collision walk, string contents and symbol comparisons. A different reference cannot prove inequality.
3. Share the existing bounded hash absence proof between compact single-key operations and grouped initialization in `compact-record-access.ts`. Preserve the hash validity bit. Only a null slot after known unequal hashes proves absence. Fall back to the full lookup at that parent on a collision, unknown entry or exhausted budget.
4. Give `compact-record-shapes.ts` a lookup-only mode. An existing edge for the exact immutable parent and literal key proves the field is new to that shape. A miss cannot allocate or publish. Check the current prototype chain even on a hit, then publish. This retains no extra objects and needs no invalidation bits.
5. Exercise native declarations, synthetic entries, mapped arguments, compact records and materialization, symbols, string wrappers, collisions, deletion and growth. Verify host output and compare individual verdicts across affected editions.
6. Compare the same unchanged parser against the original compiler, an identical control, the historical direct module and V8. Separate compile, startup, parse, memory and module size. Inspect the emitted code and test composition with the other property changes.


## Results on 15 December 2026

The baseline is main `47a26a20ff39`, with the same tree as the measured PR head above. The performance driver is the unchanged Acorn module (230,975 bytes, SHA-256 `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`) parsing itself in module mode, ECMAScript 2025. All Prepared variants run as standalone WasmGC, with no imports and no abort bodies. The combined O4 module has SHA-256 `2e457f655ebf978b9f32392ff4a90ea2f32392ff4a90ea2f3235ac180748e079b1e6a88f5f6dcc0`.

### What changed

- With typed keys alone, O4 eliminates both equality casts in `__get_with_property_read_base` and two of three in `__ordinary_object_findOwn`. On arm64 the optimized code shrinks from 3,600 to 3,504 bytes and from 2,124 to 2,080 bytes respectively. Insertion pays one cast. The direct compatibility representation stays unchanged.
- The combined build takes 907,766 ordinary lookups instead of 1,012,421. All 743,357 hits remain. Four sites lose 104,655 misses. Loop iterations inside the ordinary finder fall from 570,176 to 324,274. Three warm executions agree and a second instrumented run reconciles 65 call sites. The bounded check itself still costs work. These are counts, not time shares.
- The change does not shrink the 12,248-byte optimized `nextToken` body. Native V8 uses 4,056 bytes and inlines six functions there. A subsequent optimization can carry a proven object reference from a guarded pure array-tail read into the caller. A user call may invalidate a descriptor even while the reference remains valid.

### End-to-end self-parse

Node 25.9.0, arm64, six rotated forward/reverse groups with two identical control arms. Each process warmed up 20 times and ran 15 paired blocks of two parses. The table shows medians in milliseconds, except for compiler and optimizer in seconds. Build times are single observations under differing concurrent load. The historical direct artifact was reused. The V8 load column measures module import.

| Variant | Compiler s | O4 s | Harness | Module | Init | Cold | Warm | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| main | 32.445 | 32.620 | 32.370 | 10.167 | 21.656 | 135.731 | 35.137 | 2,993,642 |
| Typed keys | 30.873 | 51.429 | 31.954 | 10.041 | 22.062 | 138.151 | 34.798 | 2,993,485 |
| Prototype probe | 30.711 | 32.064 | 32.820 | 10.021 | 21.404 | 139.560 | 34.815 | 2,994,313 |
| All three | 54.803 | 39.255 | 32.568 | 9.991 | 21.394 | 139.536 | 34.428 | 2,994,194 |
| Historical direct | — | — | 34.077 | 7.244 | 27.506 | 287.110 | 71.733 | 2,925,509 |
| V8 | — | — | 32.916 | 2.264 | 0.058 | 16.759 | 3.953 | — |

The paired median compares each block against the mean of both controls, then takes medians within and across groups. Typed keys alone gave −0.74% and the duplicate control differed from the first by −0.79%. The prototype probe gave −1.09%. Together with transition reuse the change gave −2.00% wall and −1.99% thread CPU. All six wall deltas were negative (−2.83% to −1.12%). This measures the bundle and does not establish a separate gain for every edit. Throughput is 0.115× V8 and 2.08× the direct artifact.

O4 grows by 552 bytes. The median estimated allocation per parse was 11.424 MB on main and 11.422 MB combined. Retained heap per live AST was 6.746 MB for both across three processes with explicit GC. There is no material memory change.

### Correctness

- 893 tests passed in 25 targeted files. The real transition helper cannot publish on an unverified miss. After warming an append, a newly installed setter reenters on the original receiver and throws. An inherited non-writable field behind a full-hash collision still rejects the strict write. The existing suite also fills the transition table and checks equal strings with distinct identities.
- On both pristine main and the candidate, the old virtual string descriptor mutation check expected a failure before the transaction authenticated its bodies. Assert the exact altered function at seal time. No production verifier changed.
- All 23 ASTs, parseExpressionAt and tokenizer agreed before and after O4. The independent tokenizer and parser streams agreed on all 41,890 tokens including EOF and each rejected all four negative controls in both runs.
- The standalone sample matched each of 60 verdicts and error signatures on ES3, ES5, ES2015, ES2022 and ES2025. All 54 passes verified IR execution. Four existing compile errors and two existing execution failures remained. Six ordinary JS-host binaries and two admitted Prepared host binaries matched byte for byte. Four refusals also matched. Full checks remain with the merge queue.
