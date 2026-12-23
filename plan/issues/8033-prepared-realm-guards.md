---
id: 8033
title: "Reuse initialized realm and closure layout proofs across shared reads"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: m
feasibility: hard
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7354, 7784, 7924, 8032]
assignee: "ttraenkler/codex"
---

# Reuse initialized realm and closure layout proofs across shared reads

## Evidence

On 16 December, the optimized standalone module from `be81f89f4ae78` (SHA-256 `53310ed4e8fbe9e1e5c2e081df876bc464b2fce81ad3d999f57e2d9b39bdf066`) entered the 24,690-byte realm initializer 64,640 times per warm self-parse. The fused property reader accounts for 52,021 calls and array creation for 8,926. The matcher received 362,937 calls, 203,814 through bag resolution. Plan 7924 already avoids scanning the catalog for source closures. Several readers still cross a function boundary to classify an owner whose type or realm state they have just tested.

In a post-O4 diagnostic on that binary, gating 1,041 initializer sites on state 2 saved 3.22% paired time across six groups. Specializing object and closure tests alone saved a median 0.92% with one slower group. Both together saved 3.64% across the groups but grew the module by 12,355 bytes. The paired run measured 28.71 ms for the unchanged build, 28.62 for its duplicate, 27.56 for the joint probe, 69.86 for direct Wasm and 3.89 for V8. The probe passed 23 AST and two public API comparisons. Its embedded physical coordinates only apply to that binary.

## Implementation Plan

- Use the existing `ensureBuiltinRealm` at shared held object, intrinsic and array prototype reads in the native WasmGC resources. Keep cold, reentrant and failed initialization observable. The only completed state is 2. Load the live global after the check.
- In `builtin-function-bodies.ts` let initialized ordinary objects resolve their own bag directly. In `hinted-data-get.ts` reuse its existing closure root and ready checks, excluding every runtime metadata type using the same evidence as the full matcher. Keep the singleton, realm, lifted signature and metadata checks for candidate builtins. Read mutable descriptors on each access.
- Compare the first change alone, classification alone and their combination with the same input, complete warm parse and independent controls. Count the affected calls and separate code size, time and allocation. Check exact ASTs, both API cases, token streams, deliberately broken oracles, descriptor mutations, failed startup, reentry and foreign or forged functions. Verify JS-host identity and compare scoped test262 results with the predecessor across affected editions.

## Implementation and measurements

The selected implementation shares `readBuiltinRealmGlobal` in the compiler. Each generated read tests the live completion state before entering the large initializer. The classification change handles the ordinary object case without asking the function matcher and uses `branchOnBuiltinMetadata` in both the hinted reader and the matcher. Reentry and previously failed initialization still enter the original code. No pointer to a user object, descriptor, or value is retained between reads.

The predecessor and upstream merge `9b15ab4d60479` have equal trees. The final candidate matches all 2,735 tracked compiler, input, example and configuration files of the measured checkout. All builds used the unmodified Acorn 8.16.0 module (230,975 bytes, SHA-256 `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`) parsing itself in ECMAScript 2025 module mode under Node 25.9.0, ARM64. Standalone builds required the Prepared program, with no imports and zero aborted bodies. Binaryen O4 retained names and reported its standard omission of unsupported flatten for try_table. The selected O4 SHA-256 is `1494c999df429e38f63e3397cab8cc8cc8486c38c4aa37d000cddf76bd35517d`.

### Component comparison

Six fresh processes alternated run order, with 20 warmups and 15 paired blocks per process. The paired column is the median of within-process block ratios against the two copies of main. It need not equal a ratio of reported wall medians. A separate copy of each artifact counted calls over repeated parses.

| Build | Warm ms | Paired time | Initializer entries | Matcher entries | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Main | 29.187 | 0.00% | 64,640 | 362,937 | 2,919,148 |
| Duplicate | 28.874 | −0.44% | 64,640 | 362,937 | 2,919,148 |
| Ready checks | 28.324 | −2.47% | 1,750 | 362,937 | 2,927,436 |
| Layout classification | 28.843 | −0.95% | 64,640 | 105,805 | 2,919,147 |
| Both | 28.033 | −4.28% | 1,750 | 105,805 | 2,927,435 |
| Relocated bootstrap, rejected | 35.336 | +21.20% | — | — | 2,854,120 |
| Historical direct Wasm | 71.431 | — | — | — | 2,925,509 |
| Native JS on V8 | 4.506 | — | — | — | — |

The combined change improved all six groups by 2.34% to 6.02%. The classification-only effect was small, and all its paired results had the same sign. The relocated bootstrap moved state writes outside the sole writer accepted by `structuralWriters` in `receiver-layout.ts`. This disabled the layout helpers, including `__bind_layout` and `__read_literal_field`. The smaller module lost a major optimization. The writer check remains intact.

### Shared guard comparison

A separate run kept the original state writer and outlined the ready check as a 13-byte Wasm function. This preserved the layout helpers and added only 104 bytes over main, at the cost of 62,906 extra helper calls. The selected inline version saved a paired median 0.61% against it and had the lower median in all six groups. That difference is small relative to duplicate variation, so the exact advantage is uncertain. We chose the inline version for its simpler runtime contract, with no additional function reservation. It grows the module by 8,287 bytes (0.28%) against main. There is no measurable allocation or retention saving.

| Build | Harness ms | Read and hash ms | Module load or compile ms | Init ms | Cold parse ms | Warm parse ms | Thread CPU ms | Allocated B/parse | Retained B/AST |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 31.426 | 1.514 | 9.652 | 21.087 | 112.263 | 29.198 | 29.194 | 10,956,627 | 6,283,929 |
| Duplicate | 32.869 | 3.813 | 9.751 | 21.018 | 114.735 | 28.671 | 28.680 | — | — |
| Inline | 32.256 | 6.155 | 9.641 | 21.241 | 110.708 | 27.119 | 27.123 | 10,956,941 | 6,283,928 |
| Shared | 31.657 | 5.249 | 9.509 | 21.194 | 108.474 | 27.754 | 27.750 | 10,957,420 | 6,283,927 |
| Historical direct Wasm | 31.766 | 6.624 | 6.955 | 23.229 | 253.605 | 70.967 | 70.858 | 23,659,497 | — |
| Native JS on V8 | 31.844 | 1.525 | 2.165 | 0.056 | 16.761 | 3.933 | 3.940 | 5,944,109 | 3,726,309 |

The selected variant reduced paired time by 5.61% in this second run (3.73–7.66% across six groups). The identical control was 1.10% faster than the first copy. Warm speed was 0.145× native JS. The source compiler took 30.65 s and O4 took 31.72 s on this build. The main artifact took 42.75 s and 32.16 s respectively. These are individual builds under varying load. The historical direct artifact was replayed without rebuilding.

### Machine code and semantic checks

TurboFan generated 196,032 bytes of ARM64 code for the initializer in each build. The reduction of 62,890 entries avoids calls into that body. Its size does not describe the number of instructions run on a warm return. The fused property reader shrank from 4,940 to 4,908 bytes and the ordinary getter from 4,100 to 4,068 bytes. Both lost a direct call site. Bag resolution grew from 368 to 408 bytes. The outer nextToken still occupied 14,048 bytes against 3,912–4,056 for native JS. The remaining gap extends well beyond these checks.

- Each comparison build matched all 23 full ASTs and both public API cases before and after O4. The selected build matched 41,890 tokens in each of the parser and tokenizer streams, raw and optimized. Each rejected the four deliberate mutations. Fifteen JS-host binaries remained identical and all eleven refusals matched.
- All 98 focused tests across eight files passed with Prepared validation enabled. The native fixture checks initialization and matcher counts on a diagnostic module copy, cold, reentrant and poisoned states, a replaced prototype global, mutable source closure properties and foreign or forged carriers.
- Compared 626 scoped test262 files in standalone IR mode on each build with exact manifest and completion checks. The set covered array creation and operations, call and apply, prototype and property reads, hasOwnProperty, string operations, branches, loops and three staging cases. All statuses, execution verification flags, test reachability and errors matched. Both runs exited nonzero with the same 103 compile errors and 75 verified runtime failures. Of 448 passes 362 were verified IR and 86 were unverified. For all 437 verified executions the source hashes matched. Every verified binary grew, by 99 to 2,223 bytes, median 422. This comparison covers the scoped cases and does not certify the full suite.
- The six source files shrink by eight lines in aggregate. The source and function size, coercion and oracle gates passed. The dead-export preservation check passed, with its strict deletion analysis still open on dynamic imports in `src/optimize.ts` and `src/runtime/platform-capability-adapter.ts`. Main then advanced to `0ad9df1d4da6f` with only npm compatibility reports changed. The compiler, tests, scripts, examples and build inputs remain identical to the comparison base.
