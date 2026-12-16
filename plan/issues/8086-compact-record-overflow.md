---
id: 8086
title: "Store overflow fields of compact records on demand"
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
related: [7983, 8000, 8060, 8084]
assignee: "ttraenkler/codex"
---

## Problem

On 16 December 2026 the full Prepared IR standalone compiler at c8222c170a9f (same compiler sources as 672ccd8360667) reserved nine value references for every compact ordinary record. Acorn creates 41,095 such records per self-parse. Just 607 require an eighth field. V8's native in-object field access and separate property backing store motivate the split. ECMAScript property semantics determine the result independently of either representation.

The experiment retained 5,788,723 instead of 6,283,931 bytes per AST and allocated 10,330,876 instead of 10,957,319 bytes per parse. The optimized Wasm grew by 322 bytes. Twelve paired groups put the median change at +0.03%, within the variation of identical copies. Six direct fields save an additional 26,648 retained bytes but cause 5,362 overflow allocations per parse instead of 607. Both counts were checked at the sole tail allocation site in each optimized artifact. Timing and allocation counters use separate runs.

## Implementation Plan

1. Keep the nine-key logical shape and the existing growth limit. In `src/backend/wasmgc/program/compact-record-storage.ts`, describe seven inline values and a three-value auxiliary struct. Use the existing monotonic property count to distinguish an ordinary seventh value from a reference to the auxiliary storage. Never infer the distinction from a user value. Construct the extra storage on the eighth append and publish the count only after all fallible validation. Share the slot calculation across reads, replacements, appends and materialization.
2. In `src/backend/wasmgc/program/compact-records.ts`, register the auxiliary type only with the compact layout. Keep the ordinary fallback and avoid changes in programs without records. Use the shared accessors throughout `compact-record-access.ts` and `compact-record-reads.ts`. Preserve inherited setters, two-write preflight, descriptor mutations and insertion order across materialization.
3. In `tests/issue-7983-compact-records.test.ts`, count logical reads independently of migration and pointer loads. Check aliasing and transitions through six to ten keys, including overwrite before and after overflow, inherited setters, deletion, a descriptor change that invalidates a paired store, and reflection. Verify allocation counts on instrumented copies. Compare the original with JavaScript.
4. Require the exact 23 ASTs, both API controls, parser and tokenizer streams, mutation cases, unchanged JS-host bytes and identical verdicts in the selected standalone test262 corpus. Record the full warm parse with original inputs, native V8, prebuilt direct Wasm and byte-identical controls. Report the build, optimizer, harness, initialization, cold run, retained heap and module size separately. Check the interaction with typed receiver forwarding independently.

Accept the change if it reduces retained and allocated bytes without a reproducible warm slowdown or semantic regression. Keep the compiler independent of application identifiers and never expose the internal auxiliary object to JavaScript.

## Result on 2026-12-16

Seven direct references replace nine in the common layout. The eighth append allocates storage for values seven through nine. The count proves which representation is live. Updating a key, reading a pair and materializing the object all use the same ordinal mapping. A descriptor edit or deletion still materializes the ordinary object. Independent review identified a missing check of the eighth payload after the tenth write. The growth test now observes it directly.

Unmodified Acorn 8.16.0 parsed its own ECMAScript 2025 module on Node 25.9.0 ARM64. Standalone Prepared IR used no imports or abort bodies. The self-parse kept the AST inside Wasm and returned its 422-statement count. Each of twelve rotated groups used fresh processes, 20 warmups and 15 paired blocks. The reference was the compiler from main c8222c170a9f. Its O4 module had SHA-256 `fe08f90f1e5c457b49793d36b00358227073db1ecf4959104db8d6e40440c19f`. The final implementation reproduced both experimental binaries byte for byte. Its O4 SHA-256 was `29e1e5c0ba653696700d43da8ad17604febf7f04dfd5b1668e8e8590caeceba6`.

| Layout | Compiler | O4 | Harness | Read | Module load | Init | Cold parse | Warm parse | Module bytes | Allocated per parse | Retained per AST |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Nine fields | 31,564 | 32,238 | 33.90 | 1.58 | 10.12 | 22.87 | 138.29 | 23.84 | 2,930,227 | 10,957,319 | 6,283,931 |
| Six fields | 31,748 | 30,268 | 33.98 | 1.63 | 10.11 | 22.99 | 135.93 | 24.18 | 2,930,599 | 10,247,092 | 5,762,075 |
| Seven fields | 32,082 | 32,629 | 34.36 | 1.60 | 10.29 | 23.61 | 136.78 | 24.01 | 2,930,549 | 10,330,876 | 5,788,723 |
| Historical direct | — | — | 34.32 | 2.11 | 7.82 | 28.54 | 304.38 | 73.59 | 2,925,509 | 23,654,597 | — |
| Native V8 | — | — | 34.36 | 0.42 | 2.36 | 0.07 | 18.21 | 4.25 | — | 6,035,852 | 3,726,317 |

Times are milliseconds and memory is in bytes. Compiler and optimizer timings are single builds. O4 omitted the unsupported Binaryen flatten pass for standardized try_table. Direct Wasm was prebuilt. Read includes hashing. Module load covers Wasm compilation or loading native JS. Memory was measured separately from timing.

With seven direct slots the retained heap dropped 7.88% and allocation fell 5.72%. The module grew by 322 bytes. The paired median difference in warm time was +0.03%, with five faster groups out of twelve. The identical reference measured 23.76 ms and the two copies differed by −3.32% to +3.82% across groups. A separate fourteen-group run measured 23.78 ms for main and 23.81 ms for seven slots, a paired change of +1.27% with six faster groups. Identical controls varied from −3.56% to +1.94%. Adding the storage change to the experimental typed receiver build gave −0.16% in that series. The evidence supports a memory reduction. It establishes no speedup.

### Validation

The four focused suites passed all eight cases. The raw and O4 builds each matched 23 full ASTs and both public API controls. For each artifact the parser and tokenizer each matched 41,890 tokens including EOF and rejected four deliberately corrupted expectations. All 49 mutation cases matched V8. The storage experiment also passed 15 prototype and shape controls on both the original and instrumented versions.

All 26 JS-host artifacts matched byte for byte. All 320 selected standalone test262 verdicts, diagnostics and path checks matched the reference, with 102 passes, 42 failures and 176 compile errors. The sample covers affected behavior and does not establish a full edition score.
