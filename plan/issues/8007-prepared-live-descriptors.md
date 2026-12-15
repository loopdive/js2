---
id: 8007
title: "Reuse live descriptors across Prepared receiver and property reads"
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
related: [7977, 7981, 7984, 7996, 7997, 8003, 8006]
assignee: "ttraenkler/codex"
---

# Reuse live descriptors across Prepared reads

## Evidence

On 15 December 2026 the full Prepared self-parse of Acorn 8.16.0 on main `0a1f966ec913` returned 422 statements. The O4 module SHA-256 was `2e457f655ebf978b9f32392ff4a90ea2f3235ac180748e079b1e6a88f5f6dcc0`. Instrumenting the existing module twice gave the same counts.

- Of 1,958,470 receiver reads, 1,930,232 already hit the live data descriptor. Of 28,238 entries into the binder, 18,583 found an inherited accessor and then repeated the entire lookup. The getter itself ran once.
- Of 1,212,606 remaining fused reads, 349,668 saw one options object and 185,745 saw 56 token-type objects. These reads all found own data. This observation guides the experiment. It proves nothing about future receivers.
- An earlier attempt to duplicate the complete hinted check inside callers removed 216,231 helper calls and no probe iterations. The paired median time fell 0.41% with a 0.43% difference between identical controls. The optimized scanner body grew 544 bytes. Compare a shared hot path and cold continuation before copying guards to any more sites.

## Implementation Plan

1. Measure the live descriptor case in `src/backend/wasmgc/program/receiver-layout-bodies.ts`. Preserve the exact evaluated receiver. Publish only validated bindings before any user code. On access, read the current getter or current value. Never cache the returned value. Check own replacement, prototype mutations, reentry and throws.
2. Compare a short data read in `receiver-layout.ts` and `module-field-reads.ts` against explicit descriptor flags. Prove the representation contract or retain the flags. Test null, undefined, deletion and accessor conversion. Preserve the existing key, ownership and table checks.
3. In `fused-property-read.ts`, compare a shared success path for own data with the general lookup and its exact diagnostic fallback. Use only facts available to the closed standalone backend. Preserve the compact record null-table guard and profiling.
4. Exercise the emitted functions in `tests/issue-7981-prepared-receiver-layout.test.ts` and adjacent suites, checking calls as well as observable results. Compare per-case test262 outcomes across affected editions and byte identity of host fixtures.
5. Measure the unchanged self-parse with duplicate controls, native V8 and historical direct Wasm. Keep startup and build times separate. Check ASTs, tokens, public APIs and mutations. Compare native instruction counts and heap usage with the same baseline. Preserve useful shared machinery even when a single change is inside measurement noise.

## Results on 15 December 2026

### What composes

- The layout now publishes the verified own or immediate-parent descriptor before entering user code. A subsequent read takes the current getter and authenticates its source-closure layout with the realm matcher. The caller supplies the original receiver. Builtin and missing getters use ordinary Get. Nothing is written back on return or throw. Module bindings remain own-data only.
- Read the value once for an already bound slot. The sentinel, deletion in `tombstoneOwnEntry` and conversion in `ordinary-object-descriptor-accessor.ts` clear that field before user code can observe the entry. A non-null payload therefore suffices for a data read. A null payload requires descriptor resolution and can itself be data. This does not prove presence on another object, ownership, or writability. Structural invalidation and the raw lookup helpers keep their existing guards.
- In three instrumented warm parses per artifact, the same seven inherited accessors account for 18,583 invocations. Seven first resolutions and 18,576 subsequent uses replace 18,583 trips through the general reader. Ordinary lookup calls fall from 907,766 to 833,448. The method-zero dispatch count stays at 25,835. No getter evaluation disappears. No new per-object storage or global root is needed.

### Comparisons

The initial six rotated process groups compared each change against two copies of the same main binary. The shorter load alone changed paired wall time by −0.94% and saved 19,311 bytes. Getter binding alone gave −2.50% and cost 51 bytes. Together they gave −3.49% and saved 19,260 bytes. The two controls differed by −1.41%. Directly comparing the combined build with getter binding alone gives −1.24% across the paired group medians, faster in five groups. The smaller load is useful independently of whether its individual timing effect can be resolved. Splitting the existing own-data prefix into another helper gave −0.49%, added 75 bytes and eliminated no repeated check. That experimental wrapper is not part of this change.

The regular compiler produced the same O4 binary as the combined trial, SHA-256 `20f418a26180e0a31d72e5d405ac384b5e6eeb6afda90b64c9d71c83228e1c3c`. A separate run below used the unchanged 230,975-byte Acorn module as both parser and input, ECMAScript 2025, module mode, on arm64 Node 25.9.0. Six fresh processes rotated order forward and backward with 20 warmups and 15 paired blocks of two parses per arm. Build times are single observations in seconds under differing loads. Other times are medians in milliseconds. The direct artifact was reused. V8 loads the JS module. Binaryen omitted its unsupported flatten pass for standardized try_table on both O4 builds.

| Path | Compiler s | O4 s | Harness | Module | Init | Cold | Warm | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| main | 54.803 | 39.255 | 30.991 | 9.661 | 20.912 | 129.183 | 33.915 | 2,994,194 |
| main duplicate | — | — | 31.337 | 9.730 | 21.153 | 132.763 | 33.721 | 2,994,194 |
| Live descriptors | 44.259 | 43.140 | 31.967 | 9.735 | 21.458 | 127.368 | 32.755 | 2,974,934 |
| Historical direct | — | — | 31.484 | 6.818 | 23.356 | 258.097 | 69.924 | 2,925,509 |
| Native V8 | — | — | 31.800 | 2.140 | 0.056 | 16.733 | 3.911 | — |

For each block compare with the mean of both main controls, then take medians within and across groups. Warm elapsed time fell 3.50% (3.28% to 5.31% across groups) and thread CPU fell 3.49%. The duplicate differed from the first control by −1.11% at the median. Warm throughput is 0.119× V8 and 2.13× the historical direct artifact.

Heap use was essentially unchanged across three fresh processes per build. Main and the candidate both retained 6,745,872 bytes per saved AST, compared with about 3,726,427 for V8. Allocation per parse was 11,419,361 bytes on main, 11,418,246 here and 5,719,843 on V8. The 19,260-byte saving concerns module size.

### Code and semantic checks

In V8, `JSNativeContextSpecialization::BuildPropertyLoad` records dependencies on stable prototype chains and `InlinePropertyGetterCall` can expose the constant target with the original receiver. Here the mutable cell and its invalidation establish the resolution. Calling the current getter through method-zero remains necessary until we know the target. This is a lookup optimization, not getter-body inlining.

In the captured optimized arm64 `nextToken`, instruction bytes fell from 12,248 to 12,040, decoded instructions from 2,976 to 2,924 and loads from 1,015 to 996. Both versions contain 127 internal Wasm calls, 126 calls to Wasm stubs and 441 conditional branches. The shared binder grew from 532 to 624 bytes. Native V8 inlined six functions into its 4,056-byte version of the scanner with 907 instructions and 284 loads. Counts describe static code, not execution frequency.

- The emitted module test replaces an inherited getter with an own getter which replaces itself, then re-enters. Seven source calls require six own probes and zero generic restarts. On an unpromoted receiver all seven go through ordinary Get. Also check throws, null and undefined data, setter-only properties, deletion, reinsertion and reassignment.
- All 23 ASTs and both public APIs agree before and after O4. Both standalone binaries have zero imports and zero abort bodies.
- All 60 test262 outcomes and failure signatures match main across ES3, ES5, ES2015, ES2022 and ES2025. All 54 passes verify the IR path. Four pre-existing compile errors and two execution failures remain. Six ordinary host artifacts and two admitted Prepared host artifacts match byte for byte. Four refusals match. This is a targeted sample. Full edition checks remain with the queue.
- The earlier prototype-premise test still expected a compile-time refusal for `Reflect.getPrototypeOf({})`. This failed identically on pristine main, which now supports Reflect (#7979). Verify the original function has no abort body, compare its result with `Object.prototype` against Node, and require a deliberately wrong answer to throw. The other refusal and abort checks remain.
- Both the tokenizer and the parser produced all 41,890 expected tokens, including EOF, before and after O4. Both rejected all four deliberate mutations in each build. Local suites covered 1,025 distinct cases across 31 files, counting the corrected prototype case and adjacent Reflect suite once.
