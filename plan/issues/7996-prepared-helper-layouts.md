---
id: 7996
title: "Reuse guarded own-property descriptors across Prepared runtime helpers"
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
related: [7981, 7983, 7984, 7995]
assignee: "ttraenkler/codex"
---

# Share receiver layout proofs with internal helpers

## Evidence

On 2026-12-15 the unchanged Acorn 8.16.0 self-parse on the standalone Prepared compiler from [PR 8058](https://github.com/loopdive/js2/pull/8058) executed 2,094,737 ordinary own-property searches after initialization and a cold parse. Re-emission reproduced SHA-256 `23a6bfe01ae53d71e7a2deb43a5264244e492d03ecb58bd9de56a081e5fca5c9` before probing. Both instrumented modules passed all 23 AST and 2 API comparisons.

Three internal helpers accounted for 635,470 receiver and immediate prototype searches. The live layout contained the same descriptor for 335,092 of 447,792 searches in the token region, 97,184 of 97,194 in the word scanner and 89,324 of 90,484 in the trivia scanner. The total of 521,600 counts both halves of a verified inherited pair. An inherited descriptor cannot prove an own write. These counts measure reuse opportunities, not a speed estimate.

## Implementation Plan

1. On main `9eaea0239fd5`, trace constant string-key arguments at direct internal calls in `src/backend/wasmgc/program/receiver-layout.ts` and an adjacent helper. Require the exact ordinary search target. Treat call-site evidence as a hint only. Check actual identities at runtime whenever static evidence is incomplete. Keep unsupported sites untouched. No source names or key spellings in the optimization.
2. In `receiver-layout-bodies.ts` and the helper lowering, keep own and inherited evidence distinct. Reuse the promoted receiver's existing retirement mechanism. Validate live descriptors, tombstones and the actual prototype. Preserve the original search on uncertainty, including receiver or key mismatch. Never cache absence on a mutable prototype without invalidation. Do not retain values or cross effect boundaries with unguarded assumptions.
3. Exercise hits and ordinary continuations in compiled fixtures, including own shadowing, inherited methods, redefinition, deletion, accessor reentry, replacement and prototype mutation. Check the original consumer's flags and value reads. Include a negative control for mismatched keys.
4. Compare the standalone parser against the same main, a duplicate control, the historical direct artifact and V8. Check raw and optimized ASTs, tokens, APIs, targeted test262 outcomes and JS-host bytes. Record compiler, load, init, harness, cold and warm times and module size independently. Measure the combined path with the compact first-bucket proof. Keep reusable simplifications when they enable a verified consumer even if their isolated timing is small.

## Implementation Summary

The closed WasmGC backend gives internal helpers access to the promoted receiver's existing retirement mechanism. It follows arguments of direct calls to identify repeated literal-key probes of the registered ordinary own-property search. The call site is a prediction only. The original base, its null check and the evaluated key remain in order. A mismatched key, a different object class, or a stale parent identity continues with the original operands. The helper has no source or key name checks.

The private vector distinguishes ordinary resolved reads, own lookups and immediate prototype lookups. A resolved property by itself cannot justify writing to the receiver. A receiver insertion retires its vector in place, so the own slots may remember absence. An insertion on a prototype does not retire the receiver, so parent slots store only positive results and recheck the actual parent. Deletion tombstones the old cell. Ordinary growth moves the same live cells. Descriptor flags, getter behavior and values are still read by the caller. No negative prototype cache or realm-wide validity flag is required.

### Dynamic evidence on 2026-12-15

The required Prepared build at main `9eaea0239fd5` plus this change emitted raw SHA-256 `5b99af4684e7a10139482bcbc048a1613189a3227fa1a36c3b8e677a42e22901`. A separate emission reproduced the complete binary byte for byte before instrumentation. The probe counted entries after initialization and a discarded first self-parse. The warm parse returned 422 top-level nodes. The instrumented binary (`b426dfd0d19c19eefbae15b1c99bd5b403c161f84bcab6c51e1f13ef73897306`) also matched all 23 ASTs and both APIs.

| Lookup | Attempts | Live descriptor | Known own absence | Ordinary search |
| --- | ---: | ---: | ---: | ---: |
| Receiver | 472,470 | 299,357 | 173,102 | 11 |
| Immediate parent | 173,108 | 173,102 | 0 | 6 |

The 645,561 hits account for the difference between the earlier compact reference (2,094,737 ordinary searches) and the guarded prototype (1,449,176). There are 43 static probes across seven runtime helpers. The private vector gained 22 references, from 313 to 335, per promoted receiver and for the shared empty vector. Ordinary objects acquire no new fields. These counts do not measure retained heap or elapsed time. The 151,718 calls from the separate compact single-key walk were unchanged.

### Full warm parse and costs

Two interleaved comparisons used the same compiler at `9eaea0239fd5`, the compact first-bucket proof from [PR 8062](https://github.com/loopdive/js2/pull/8062), the internal lookup change at `b54067ab1c56`, and the two changes together. The combined build used a separate copy of the tested compiler, with exactly the two production files changed by that PR. Optimized SHA-256 digests begin with `f2b5e2f5b663`, `ac41192811c4`, `4c127a7d3fed` and `59f453251693`, respectively. Each binary was verified against its corpus receipt before timing.

Pinned Acorn 8.16.0, unchanged module input (`efb0124a960b`, 230,975 bytes), ECMAScript 2025, Node 25.9.0, driver `f2e0fb53c72a`. Binaryen O4 retained names and omitted the unsupported try_table flatten pass. Each run used six alternating forward/reverse groups, 20 warm-ups, 15 blocks of two per lane, with a second lane of the identical main artifact. The second run reordered lanes. The wall numbers are process medians aggregated by median, in ms. Startup and first-parse columns are from run A.

| Path | O4 bytes | Harness | Module | Init | Cold | Warm A | Warm B |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 2,945,289 | 30.994 | 9.476 | 20.974 | 129.576 | 40.378 | 40.028 |
| Identical control | 2,945,289 | 31.828 | 9.557 | 21.064 | 128.379 | 40.261 | 40.079 |
| Compact proof | 2,945,531 | 32.435 | 9.500 | 20.844 | 128.285 | 39.309 | 38.966 |
| Helper lookup | 2,945,842 | 31.339 | 9.442 | 20.774 | 127.188 | 39.570 | 39.299 |
| Both | 2,946,084 | 31.333 | 9.403 | 20.783 | 126.878 | 38.898 | 38.297 |
| Historical direct | 2,925,509 | 31.806 | 6.888 | 23.153 | 258.406 | 69.904 | 69.959 |
| Native V8 | | 31.272 | 2.201 | 0.054 | 16.643 | 3.922 | 3.912 |

Compiler and O4 times in seconds were 35.70 and 37.67 on main, 30.85 and 33.77 with just the compact proof, 31.97 and 31.22 with just the helper lookup, and 30.74 and 30.93 together. These are individual builds. The direct binary was reused.

Within each block, compare the lane median to the mean of the two identical main medians, then take medians by group and run. Relative to main, the helper change alone saved 2.16% and 2.14% paired warm wall. Both saved 2.85% and 4.45% (CPU 2.85% and 4.45%). Duplicate control differences were −0.11% and −0.08%. The direct paired comparison of both against the compact proof alone saved 0.36% and 1.68%, faster in 11 of 12 groups. The combined build parsed at 0.101× and 0.102× V8. The lookup added 553 optimized bytes on either base. The effect on elapsed time is much smaller than the reduction in searches. The caller still verifies descriptor flags and values. The shared presence and ownership proof leaves those checks available to later specialized consumers.

### Correctness

All four standalone IR combinations produced 23 exact ASTs and both expected public API results in raw and optimized form. The required compiles reported zero abort bodies and both binary forms had zero imports. The test in `tests/issue-7996-prepared-helper-layouts.test.ts` runs a real compiled scanner under ten scenarios. The results match Node through receiver shadowing, inherited state, same-key reinsertion, descriptor changes and getter reentry. A counter verifies hits and refills on the real execution path. Deliberately changing the actual key or parent forces ordinary lookup, and a deleted method is rediscovered on reinsertion.

Two targeted test262 comparisons against the corresponding reference for each variant retained 13 passes and two known compilation errors (Reflect.ownKeys and Set.prototype.union) across 15 files in five editions. The 18 emitted artifact hashes matched in each comparison. These samples do not certify every edition. Six ordinary JS-host outputs and two admitted Prepared host outputs were byte-identical on both bases, and four Prepared refusals were identical. The direct full-parser builder and the scanner fixture provide positive controls for this change.
