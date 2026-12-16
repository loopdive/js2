---
id: 8000
title: "Share immutable field layouts across compact Prepared records"
status: done
completed: 2026-12-15
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: m
feasibility: hard
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7983, 7987, 7995, 7997, 7999]
assignee: "ttraenkler/codex"
---

# Store each compact key sequence once

## Evidence

On 2026-12-15 the Prepared record representation on main 73d584f1f2a73 still reserved nine key references and nine independent values per selected instance. The earlier [compact record experiment](https://github.com/loopdive/js2/pull/8058) found that sharing the keys alone reduced retained memory per Acorn tree from 8,823,821 to 6,745,869 bytes on a broader allocation strategy. That measurement needs a fresh control for the current site selector.

An independent capture from d7882032eafc reproduced raw SHA-256 `c688fcfde01c194962541baa377194900830a3f8f56132aaf1c43260bd76055e` before probing. With a bounded transition table, the second unmodified self-parse had 69,508 transitions to existing layouts and 39,720 grouped initializer hits. No new layout, materialization or saturated lookup was observed during that parse. The uninstrumented experimental raw and O4 artifacts passed 23 exact AST cases and both public APIs. This measures the opportunity. The production compiler must handle changing shapes, arbitrary key spellings and misses.

## Implementation Plan

1. In `src/backend/wasmgc/program/compact-record-storage.ts`, replace nine repeated key fields with one private reference to an immutable ordered key sequence. Keep the nine independent value slots on each object. Read both the current keys and values during materialization, release obsolete references and leave the existing ownership, sequence and map rules intact. Preserve the allocation selector.
2. In `src/backend/wasmgc/program/compact-record-shapes.ts` build a bounded per-instance table of transitions from a parent row and a validated literal. Check both identities on every hit. No object values, user strings or prototype facts belong in the table. On a collision, exhausted budget or unrecognized key, resume ordinary storage before any visible write. Reuse the WasmGC instruction and type builders. Keep lookup separate from property semantics and avoid a second record representation.
3. In `src/backend/wasmgc/program/compact-records.ts` and `src/backend/wasmgc/program/compact-record-access.ts` reuse the existing per-read, per-append and grouped prototype guards. Prepare the complete row before changing any value. Share the grouped initializer logic, keep distinct literal order and retain the original generic continuation. Existing consumers of literal globals and module fields must still select. The representation must support subsequent checked direct access by a common field ordinal.
4. Check positive sharing and negative controls in `tests/issue-8000-prepared-shared-record-keys.test.ts`. Compare actual emitted behavior against native JS across different orders, different values on one layout, dynamic equal keys, hash collisions, exhausted capacity, reentrant accessors, exceptions, reflection, enumeration and alias mutations. Require scoped test262 parity across editions, byte-identical host samples and a fresh independent review.
5. On the same source baseline compare the unmodified complete Acorn 8.16.0 self-parse with and without sharing, with a duplicate control, historical direct Wasm and native V8. Measure allocation and retained trees independently from warm wall and thread CPU. Report compiler, optimizer, harness, module, init, first parse and bytes separately. Check all 23 ASTs, both APIs and both complete token streams. Evaluate memory savings independently from speed, without claiming a speed-up inside control noise.

## Implementation Summary

Every compact instance now holds one reference to an immutable ordered key sequence and nine independent values. The shared table has 512 entries and examines at most eight candidate edges. Only an immutable module literal can enter a new row. The key hash selects candidates and the exact parent and key references decide hits. A grouped initializer verifies the whole sequence and current prototypes before publishing any field. A miss or exhausted table resumes the original operation with its evaluated arguments. The ordinary property table takes sole ownership when exposed.

Reused the same immutable-key check at five sites. An independent review prompted fresh typed instructions for both probes and one shared null builder. The expanded tests check an equal-hash clone with identical text, colliding parents followed by the same child, reentrant setters, ordered writes and saturation with 576 combinations. Seven targeted tests passed across four files. The reviewer found no outstanding issues.

### Memory and interpretation

Across three independent processes per build, the median retained increment per live AST dropped from 8,823,821 to 6,745,872 bytes (−23.5%). Each process kept six complete self-parse trees alive, with four forced collections at each boundary. In separate batches of 12 parses, median allocated bytes per parse dropped from 14,058,071 to 11,417,590 (−18.8%). The combined build retained 6,745,869 and allocated 11,417,930 bytes. The counter measures V8 heap allocation, not peak resident memory. O4 module size grew 34,126 bytes (1.15%). Treat the memory saving as the primary gain. The immutable row is also an identity that future consumers can check before using fixed field positions.

### Full self-parse on 2026-12-15

The control is main 73d584f1f2a73. The only intervening change before e0c1d70e23eb9 was an npm data refresh. All four source builds used the same compiler sources apart from the two changes being compared. Acorn 8.16.0 parsed its unmodified 230,975-byte ES module as ECMAScript 2025. All 422 top-level nodes were required. Node 25.9.0 (arm64, V8 14.1.146.11-node.25) ran a separate process for each variant. Both Wasm paths have zero imports. Only the JavaScript control runs Acorn as JS. The old direct module is the pinned earlier artifact, with no new compiler timing.

Eight groups of `tests/dogfood/acorn-prepared-paired.mjs` reversed and rotated the order with 20 warmups and 15 paired blocks of two full parses per process. The table shows medians across groups. Build and Binaryen columns are single observations in seconds. Other times are milliseconds. Load is V8 Wasm compilation or JS import. Init includes instantiation and module startup. Harness is process startup. Warm timing excludes all three, file reading, hashing and validation. O4 omits Binaryen's unsupported flatten pass for try_table.

| Build | Compiler s | O4 s | Harness | Load | Init | Cold | Warm | Thread CPU | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Control | 31.39 | 35.39 | 31.88 | 9.73 | 21.27 | 138.13 | 38.96 | 38.96 | 2,959,196 |
| Duplicate | same | same | 32.21 | 9.73 | 21.14 | 132.69 | 38.81 | 38.82 | 2,959,196 |
| Shared keys | 34.59 | 33.14 | 31.87 | 9.87 | 21.43 | 135.14 | 38.64 | 38.64 | 2,993,322 |
| Prototype data hit | 31.83 | 31.45 | 32.13 | 9.69 | 21.34 | 137.04 | 36.32 | 36.33 | 2,959,160 |
| Both | 31.85 | 32.17 | 31.60 | 9.87 | 21.85 | 135.70 | 36.28 | 36.28 | 2,993,286 |
| Old direct | — | — | 32.38 | 7.22 | 24.94 | 271.32 | 70.40 | 70.25 | 2,925,509 |
| Native JS | — | — | 32.41 | 2.26 | 0.06 | 17.06 | 4.26 | 4.20 | — |

Relative to the mean of the two controls within each block, median warm time fell 1.14% with shared keys, 6.81% with the data hit and 6.75% together. Both the data hit alone and the combination won in all eight groups. Shared keys on top of the data hit changed time by −0.45% with mixed signs, inside the duplicate-control variation (−0.68% median). There is no established extra speedup from adding the layouts. The combined build reaches 0.117× native V8 throughput.

O4 SHA-256 prefixes in table order are `337c1421d950` (twice), `5d5b3a63c42c`, `04cc9917b124`, `1b3bc4dc8396` and `61ca065345a7`. The Acorn source prefix is `efb0124a960b`.

### Correctness

All four raw and optimized standalone builds passed 23/23 exact AST cases and both public API checks without imports or emitted abort bodies. A separate token driver for the combined build checked 41,890 tokens from each of the tokenizer and parser including EOF. Both streams matched on raw and O4 and rejected four deliberate mutations per stream.

The scoped standalone test262 set covered 60 files across ES3, ES5, ES2015, ES2022 and ES2025. All four variants matched each file's verdict, error signature and Prepared attribution. The 54 passes had confirmed Prepared execution. Four existing compile failures and two existing execution failures remained. This set exercises prototype reads but contains no selected compact allocation. The emitted-module tests and Acorn runs cover that representation. Six JS-host products and two admitted Prepared host products were byte-identical across all variants. Four host refusals also matched. The merge queue provides the broader edition check.
