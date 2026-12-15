---
id: 8008
title: "Reuse native Boolean values and shorten Prepared truth tests"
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
related: [7354, 7732, 7987, 7991, 8007]
assignee: "ttraenkler/codex"
---

# Reuse native Boolean values and shorten Prepared truth tests

## Evidence

On 15 December 2026 the full standalone Prepared Acorn 8.16.0 self-parse with live descriptors (O4 SHA-256 `20f418a26180e0a31d72e5d405ac384b5e6eeb6afda90b64c9d71c83228e1c3c`) returned 422 statements in each of three instrumented warm runs. Of 1,174,433 ToBoolean calls, 744,048 passed Booleans, 199,046 undefined, 103,040 null, 109,618 objects or functions, 11,253 strings and 7,428 small integers. The Boolean arm took 29 arm64 instructions including nine loads in the optimized helper. A Boolean-only observation at 268 of 346 active call sites is no proof about their next execution.

A byte-level trial on that binary moved the Boolean arm before the null test. The complete warm parse took 32.364 ms against 33.095 and 32.812 ms on identical controls. The paired median improved 2.00% across six rotated processes. Moving the string check and simplifying the floating-point comparison at the same time gave 32.365 ms and a paired 2.28% improvement. The controls differed by 0.81%. Both optimized arms improved in every group. Direct Wasm took 70.330 ms and V8 took 3.967 ms. These are exploratory observations. No boxed double or BigInt reached this helper in that run.

## Implementation Plan

1. In `src/runtime/wasmgc/values/primitive-layouts.ts`, reuse the single builder and the existing typed arm. Permit a closed Prepared caller to test the disjoint non-null Boolean carrier immediately and return its actual payload. Let every other value continue through the remaining ECMAScript cases. Keep ordinary output unchanged. Use absolute value greater than zero for doubles in the compact path and eliminate the temporary when unnecessary. Keep wide BigInt distinct from low-word zero.
2. Select the schedule in `src/backend/wasmgc/resources/native-dynamic-values.ts` at the native standalone reservation. Keep a single owner of the instruction sequence and local layout. No compiler flag, source-specific recognition, profiler requirement or duplicated conversion ladder. Review direct Boolean producers for a proof that can remove the entire call without duplicating Session C's syntax analysis.
3. Exercise the emitted path and mixed values in `tests/issue-7354-t-truthiness-null.test.ts`. Check reassignment and false controls, boxed numbers, NaN, signed zeros, empty and nonempty strings, wrappers, objects, null, undefined and BigInts. Compare test262 outcomes across editions and JS-host binaries against the actual parent.
4. Compile unmodified Acorn on the regular path, verify ASTs, both token streams, public APIs and negative controls before and after O4. Compare generated arm64 code with the parent and V8, and measure complete warm and cold parses in paired rotated groups with identical controls, direct Wasm and native V8. Report compiler, optimizer, harness, module, initialization, size and heap separately. Verify composition with live descriptors independently of the earlier byte-level trial.

## Results on 15 December 2026

The standalone Prepared path tests a non-null Boolean first and returns the payload. Every miss reuses the converted reference. The shared definition returns its locals with its body. The two ordinary schedules keep their original code. No profile fact becomes a type assumption.

[V8 in Node 25.9.0](https://github.com/nodejs/node/blob/v25.9.0/deps/v8/src/compiler/turboshaft/machine-lowering-reducer-inl.h#L1632-L1738) can use root identity and, with static roots, their address order. Private WasmGC references have no such address order. Use the existing concrete carrier test and the same ordered comparison of zero with the absolute value for doubles. This handles both zeros and all NaNs with one floating comparison. In the emitted arm64 code the Boolean path went from 29 instructions and nine loads to 15 and five, counting the frame restore. The entire helper grew from 364 to 368 bytes of instructions. Its Wasm module shrank by nine bytes. The 12,040-byte optimized `nextToken` body still has 996 loads. A shorter helper does not remove its callers.

### Composition

Use unmodified Acorn 8.16.0, ECMAScript 2025, source SHA-256 `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`. Compile and replay with `tests/dogfood/acorn-prepared-standalone-corpus.mjs`, then use `tests/dogfood/acorn-prepared-paired.mjs` with Node 25.9.0 on arm64. The lockfile Binaryen O4 sequence preserves names and omits the unsupported flatten pass for try_table. Compare the parent of the live descriptor change (`80b8c69f95bf`, same compiler as `0a1f966ec913`), this change alone, main `df839bf5cb9a` with descriptors, and both together (`0843cdbb5dd5`). The combined O4 SHA-256 is `17ad0e569c27249603f21ec095985eddc792bd37ddcca4e97a534f115efa41a0`.

Each of six rotated forward/reverse groups used a fresh process per build, 20 warm-ups, then 15 paired blocks of two full self-parses. Every parse returned 422 statements. Times below are medians over the 30 warm observations or the corresponding one-time phase per process, then across groups. Source compilation and optimization are single shared-machine observations in seconds. Other times are milliseconds. The historical direct artifact was reused. No startup phase is included in warm parse time.

| Build | Source s | O4 s | Harness | Module | Init | Cold | Warm wall | Warm thread CPU | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Neither | 54.803 | 39.255 | 30.624 | 9.545 | 20.942 | 129.320 | 33.977 | 33.974 | 2,994,194 |
| Boolean first | 32.207 | 32.143 | 31.438 | 9.604 | 21.166 | 126.663 | 33.195 | 33.195 | 2,994,185 |
| Main with live descriptors | 44.259 | 43.140 | 32.385 | 9.661 | 21.398 | 126.963 | 32.738 | 32.745 | 2,974,934 |
| Main duplicate | — | — | 31.468 | 9.689 | 21.206 | 125.254 | 32.656 | 32.657 | 2,974,934 |
| Combined | 49.753 | 48.754 | 31.132 | 9.672 | 21.054 | 126.451 | 32.484 | 32.476 | 2,974,925 |
| Historical direct Wasm | — | — | 31.514 | 6.703 | 23.759 | 253.269 | 70.445 | 70.256 | 2,925,509 |
| Native JS on V8 | — | — | 31.270 | 2.147 | 0.052 | 16.532 | 3.926 | 3.910 | — |

Compare the two-sample medians within each block before taking the median per process and across groups. Against neither, the paired wall reductions were 1.55% for the Boolean schedule, 3.12% for live descriptors (mean of both controls), and 4.03% together. Both changes together beat neither in all six groups. Against the two current main controls, the incremental reduction was 1.12% for both wall and thread CPU. Five of six wall groups improved, one was 0.04% slower. The duplicate differed by −0.06% in paired wall. In a separate five-lane run before adding the descriptors, the Boolean change improved paired wall 2.23% with six groups in agreement. The combined build reaches 0.121 times V8 throughput. These measurements support a cumulative benefit without establishing a larger-than-additive interaction.

The paired heap check used three fresh processes per build with forced collection outside the timing run. Main and the combined build retained 6,745,872 bytes per saved tree. Allocation per parse was 11,418,645 and 11,419,186 bytes respectively, essentially unchanged. V8 retained 3,726,328 bytes per tree and allocated 5,625,281 bytes per parse in this run. Neither metric measures peak resident memory.

### Validation and next use

- In the mixed branch a single reassigned variable takes 20 values including null, undefined, wrappers, both signed zeros, infinities, NaN and a wide BigInt with zero low word. Compare against Node and reject the deliberately wrong outcome. An independent temporary counter on a copy of the emitted module observed six entries into the double arm. The shipped code contains no counter.
- Both the raw and O4 standalone builds agree on all 23 ASTs and both public APIs, with no imports and no abort bodies. The separate token driver compares label, range and value with the native tokenizer and parser through EOF. Both streams matched all 41,890 tokens and rejected four deliberate mutations each before and after O4. The nine focused suites passed all 165 cases.
- All 125 test262 outcomes and failure signatures match `df839bf5cb9a` across ES3, ES5, ES2015, ES2022 and ES2025. Of 113 passes, 107 executed the standalone IR and six were expected parse-time SyntaxErrors. Seven compile errors and five execution failures remain on both sides. This is a targeted sample. Full edition checks remain with CI.
- Six ordinary JS-host binaries and two admitted Prepared host binaries match byte for byte. Four refusals match. Fourteen historical standalone artifacts also match with fastStrictEq both enabled and disabled.
- A conservative trace of the descriptor build proves 14,555 truth tests locally Boolean. At least 556,613 tests consume field values. Only 342,830 of those were actually Boolean on this input. Use a valid proof about all reaching writes to bypass the conversion in later typed lowering. A slot identity or a single observed type does not establish that proof. [Coordination with Session C](https://github.com/loopdive/js2/pull/7526#issuecomment-7748709657) covers that boundary.
