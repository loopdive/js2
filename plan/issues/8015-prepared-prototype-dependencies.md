---
id: 8015
title: "Carry checked key hashes through compact record operations"
status: done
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
related: [7983, 7995, 8013]
assignee: "ttraenkler/codex"
---

# Carry checked key hashes through compact record operations

## Evidence

On 16 December 2026 the full standalone Prepared Acorn self-parse with [guarded binding selection](https://github.com/loopdive/js2/pull/8096) at `2a88398203ac` used 32,468 grouped three-field initializations in the Node constructor and 292,212 prototype table probes there. The generated code validates all key hashes before the walk, then reloads them inside the walk. The single-key path also reloads the same hash across own slots and parents.

In a diagnostic copy of that O4 module (`2864673829af5070ad74ded3f040ba69b6e62cb69eb038d39bb4242c47993b78`), skipping both prototype walks gave 31.975 ms warm versus 32.487 ms control over six process groups, with 32.444 ms for duplicate control, 71.763 ms direct Wasm and 3.985 ms native V8. Paired wall deltas were −0.29% for initialization alone, −0.62% for append and negative reads alone and −2.13% together. These altered binaries violate JavaScript semantics. They only motivate measuring composition and are excluded from release comparisons. The small isolated differences overlap control variation.

## Implementation Plan

1. In `src/backend/wasmgc/program/compact-record-access.ts` carry the already validated full string hash as an i32 through the own-slot scan and the shared prototype walk. Update private helper signatures in `compact-records.ts` and `compact-record-shapes.ts` and pass the current key index through `fresh-ordinary-record-body.ts`. Keep the masked probe index separate. Reuse `guardRecordPrototypes` and `proveHashedOwnAbsence` for both initializer widths and single keys. Keep key identity hits cheap. No new object fields, global roots, version counters or invalidation protocol.
2. Keep the parent and its table live at each operation. Reuse only key facts. Hash equality, missing hashes and uncertain entries still need complete lookup or ordered fallback before publishing a store. Exercise changing descriptors, collisions and grouped keys with `tests/issue-7983-compact-records.test.ts`.
3. Check generated accesses as well as behavior. Compare matched main and candidate builds with unchanged Acorn, exact ASTs, public API, tokens and mutations. Separate compile, O4, module load, initialization, harness, cold and warm parse. Include duplicate control, direct Wasm and native V8. Record size and memory separately, check host bytes and affected test262 verdicts. A smaller or simpler verified composition is worthwhile even when elapsed time is inconclusive.

## Implementation and evidence

On 16 December 2026 the single-key append, negative read and three- and five-key initializers pass the evaluated string hash to the internal prototype and transition helpers. The key and its full hash stay paired through slot checks and shape creation. A direct own read can still return before loading any hash. The current table and descriptors are checked on each operation. No JavaScript state survives the operation in a new cache. This is the same distinction made in V8 between field information and dependencies on mutable maps in `LoadElimination::AbstractState::LookupField` and `CompilationDependencies::DependOnStablePrototypeChain`.

A separate count on three identical warm parses per instrumented module found **938,312 → 567,551** executed Wasm hash-field reads across the same six helpers. This counts all reads of the hash field in those bodies, including occupants. The three-field initializer ran 36,744 times across all constructors. Its hash reads fell from 389,616 to 194,808. The single-key prototype helper ran 75,859 times and its reads fell from 181,057 to 29,339. The remaining saving was 24,235 reads in the combined getter. The 77,987 transition reads moved to their callers and are counted there. All six entry counts agreed. These totals describe Wasm execution before native optimization.

Two independent ARM64 TurboFan captures agreed on the six affected bodies. Their combined instruction regions grew from 19,188 to 19,276 bytes, with static load sites 1,429 → 1,445, stores 386 → 388, direct calls 216 → 216, indirect calls 11 → 11 and conditional branches 871 → 871. Optimizing the JS reference on the same host inlines Node into both start functions, leaving 864 and 884 bytes respectively. Removing repeated Wasm loads does not imply the same reduction in host loads.

### Four-way comparison

Acorn 8.16.0 parsed its unchanged 230,975-byte source as an ES2025 module on Node 25.9.0, ARM64. The before-binding revision was `0479032d55538`. The control was main `32824118aab25`, including [constructor binding selection](https://github.com/loopdive/js2/pull/8096). The combined compiler was `3fd31040afacc`. All 2,679 tracked compiler, dogfood and configuration files in each archive matched the corresponding revision with the stated changes. Binaryen at level 4 preserved names and omitted its unsupported flatten pass for try_table in every Prepared build. The same inputs gave the same O4 hashes as before for both controls.

The optimized Wasm fell from 2,974,706 to 2,974,592 bytes on main, and from 2,973,628 to 2,973,514 bytes before binding selection. The unoptimized reduction was 149 bytes in each comparison. Two separate heap processes per variant gave 11,423,827 → 11,421,976 allocated bytes per parse and 6,745,856 → 6,745,856 retained bytes per AST for main and combined. Native JS used 5,922,794 and 3,748,011 bytes respectively. The historical direct artifact allocated 23,662,277 bytes. It has no retained-tree export.

Wall times below are medians of 12 fresh process groups in two runs with reversed lane assignment. Each process warmed up 20 times and ran 15 interleaved blocks of two full parses. The two identical controls are independent processes. Each successful parse returned 422 top-level statements. Compiler and O4 seconds are single build observations under variable system load. The historical direct artifact was reused. The V8 load includes module import. The CPU column measures the warm thread.

| Build | Compiler s | O4 s | Process and harness ms | Read and hash ms | Load ms | Init ms | First parse ms | Warm ms | CPU ms | Speed / V8 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Before both | 31.56 | 32.03 | 31.780 | 5.726 | 9.328 | 20.876 | 123.919 | 32.158 | 32.151 | 0.122 |
| Hashes alone | 33.32 | 32.82 | 31.179 | 5.671 | 9.545 | 21.185 | 125.111 | 31.913 | 31.913 | 0.123 |
| Main | 53.17 | 47.61 | 31.593 | 1.502 | 9.580 | 21.079 | 126.050 | 31.874 | 31.879 | 0.123 |
| Main + hashes | 32.98 | 33.85 | 30.890 | 5.076 | 9.456 | 20.846 | 123.862 | 32.108 | 32.117 | 0.122 |
| Identical main | — | — | 31.803 | 3.344 | 9.444 | 20.838 | 124.506 | 32.137 | 32.144 | 0.122 |
| Direct Wasm | — | — | 31.051 | 7.490 | 6.963 | 23.794 | 254.624 | 70.034 | 69.896 | 0.056 |
| Native V8 | — | — | 30.714 | 1.329 | 2.144 | 0.055 | 16.657 | 3.918 | 3.917 | 1.000 |

Paired deltas compare each block with the mean of the identical controls before taking medians within and across processes. Hash reuse on main gave +0.69% and -1.15% in the two orders, pooled +0.41%. The duplicate control ranged from -1.32% to +38.67% across groups. Both changes versus neither gave -0.07%. The multiplicative interaction was +0.27%. One reordered group had a 38.67% control discrepancy. All groups are included. The direction changes between the two runs and there is no reliable warm speedup. Keeping one checked scalar input across the helpers reduces duplicated work without adding object metadata. The next consumer should measure the whole chain again.

### Verification

- All four compiler variants passed 23/23 AST comparisons and 2/2 API cases before and after O4 with zero imports and no abort bodies in the required compile. The combined token driver matched 41,890 tokens in both tokenizer and parser and rejected all four deliberate mismatches per stream, raw and optimized.
- Five focused suites passed 17/17 on the integrated branch. A regression test counted two hash reads instead of one in the original single-key loop. The new tests also check the unrolled own scans and the transition body, count successful private stores in both batch widths and verify the last inherited setter observes earlier writes.
- On a scoped 755-file official test262 constructor selection the verdicts were unchanged at 520 passes, 148 failures and 87 compile errors. Of the passes, 484 had verified Prepared execution and 36 did not run a test body. Six separately run staging files still had four failures and two compile errors. Error text, reachability, path verification and verified binary lengths were unchanged. This selection did not demonstrate activation. The compiled fixtures and Acorn counters above did. Fifteen JS-environment binaries matched byte-for-byte, with 11 unchanged refusals.
- The main and combined O4 digests were `2864673829af5070ad74ded3f040ba69b6e62cb69eb038d39bb4242c47993b78` and `4cfd946b747ebd8b920f4913b732f1c6e9f66006833e79360dd481aef7456203`.

### Follow-up

Across 20 static pairs of adjacent literal reads with an unchanged receiver local, 52,014 of 52,150 pair visits saw both keys in an unmaterialized compact object with clear flags in both builds. Pairs can overlap. In one two-read group all 32,550 visits found both keys at the same observed positions. This makes a shared, guarded layout check measurable. Profile positions must only predict slots. Verify both keys and the evaluated receiver before either read, preserve the original order on failure, and end reuse at any possible mutation or accessor.
