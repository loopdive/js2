---
id: 8028
title: "Reuse guarded own-field reads for saved values and number consumers"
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
related: [7960, 8007, 8026]
assignee: "ttraenkler/codex"
---

# Reuse guarded own-field reads for saved values and number consumers

## Evidence

On 16 December [the guarded Boolean consumer](https://github.com/loopdive/js2/pull/8103) left 707,567 general fused Gets in a warm self-parse of Acorn 8.16.0. Matching the instrumented call sites to the original O4 disassembly at `1cd192e362792` found 97,918 reads of one field leading to a numeric test and 83,777 reads of two fields that save the value before testing it. The compiler must not depend on these names. An immediate Boolean result loses the original value required by a later use.

## Implementation Plan

1. In `src/backend/wasmgc/program/literal-field-tests.ts` share the current ordinary-object, initialized-realm, key and descriptor checks. Select a value-producing reader at saved literal reads that feed a numeric or truth test. Keep stores, any other uses and the entire existing conversion including user-defined coercion intact. Compare a broader literal reader as a control.
2. Compare the non-null payload invariant of the live descriptor implementation with the existing live data mask. A wrong key, unmaterialized table, accessor or tombstone must resume the original Get, with no replay of any user code. A null value must retain its JS meaning. No inferred type or speculative position alone authorizes a read.
3. In `tests/issue-7981-prepared-receiver-layout.test.ts` exercise live payload changes, a coercion that mutates its input, deletion and reinsertion, getters and exceptions. Prove activation on emitted code. Check that training and replay retain the same population of remaining general reads. Quality requires a single builder for all live guards, one shared rewrite, no additional per-object state or extra call on the hit path, and no new helper when there is no eligible site.
4. Use unmodified standalone Prepared Acorn with duplicate control artifacts, native V8 and historical direct Wasm. Keep compile, optimization, module compilation, initialization, harness, cold and warm parses, module bytes and heap costs separate. Verify raw and O4 ASTs, tokens, API, mutations and unaffected JS-host bytes. Check scoped test262 across editions. Report changes to reusable facts even when isolated timing is inconclusive.

## Result on 16 December 2026

The two consumers now share one proof of a current own data property. A saved value keeps its original JS representation, stores, aliases and subsequent conversion. The small reader returns the exact payload, including null. The Boolean reader converts the current payload. Both check the realm, receiver, storage, key and descriptor on every access. Neither holds a fact across a write, callback or getter. A miss continues at the original Get, before user code. No new object field, hidden state or JS import is needed.

Both helpers are created on demand by the same rewrite after the existing body prefilter. A saved read is eligible only when its saved value immediately feeds the native truth or i31 test. The tests identify each literal separately and count actual direct returns and ordinary Gets. Training and replay see the remaining fused sites. A changed binary needs its own profile.

### Why use the live data mask

- A non-null shortcut sent 74,976 additional null-valued Boolean reads and 21,207 additional saved reads through the general path. This lost part of the previous improvement. Checking the accessor and tombstone flags keeps null on the fast path.
- Applying the non-null variant to every remaining literal produced 425,623 misses in 655,597 calls and increased paired parse time by 2.88% in the first six-group experiment. The saved-consumer variant of that experiment measured +0.16%. We kept the narrow selection and restored the mask.
- With the mask, three identical counter replays of the optimized module saw 180,013 direct returns from 180,772 saved reads (759 misses). General fused Gets fell from 707,567 to 527,554. The previous Boolean consumer retained 341,335 calls and 17,388 misses. Ordinary truth conversions stayed at 892,382, layout binds at 28,238 and own-property searches at 833,448. A smaller helper replaces the original entry point. The field access still costs a call on a hit.

### Full parse and memory

The 2,681 source, driver and configuration blobs matched `1cd192e362792` plus the one backend edit. That tree landed unchanged in [the guarded field PR](https://github.com/loopdive/js2/pull/8103) at `1aea5591cacb4`. Unmodified Acorn 8.16.0 parsed its own ECMAScript 2025 module on arm64 Node 25.9.0. Input and source SHA-256 was `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`. Full standalone Prepared compilation produced no imports or abort bodies. Binaryen O4 omitted the unsupported flatten pass for standard try_table in all IR builds. The selected O4 SHA-256 was `a52e5d5a3e7251429b8a312c0fed1cf6b850630351943a2188b9c278cb9775ab`.

Six fresh rotated groups compared the following artifacts in separate child processes, with 20 warmups and 15 paired blocks of two full parses per child. Times are medians of group medians, except for compiler and O4 times which are single observations under different loads. Load measures compilation of a Wasm module or import of native JS. The warm measurement excludes process startup, file reads, initialization and the first parse.

| Build | Compiler s | O4 s | Process and harness ms | Read and hash ms | Load ms | Init ms | First parse ms | Warm ms | Thread CPU ms | Speed / V8 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 30.97 | 32.17 | 31.926 | 1.526 | 9.811 | 21.418 | 128.369 | 31.156 | 31.161 | 0.127 |
| Identical main | — | — | 31.240 | 5.922 | 9.588 | 20.847 | 129.508 | 31.238 | 31.246 | 0.127 |
| Non-null variant | 35.66 | 32.08 | 31.901 | 5.544 | 9.773 | 21.025 | 125.620 | 31.499 | 31.504 | 0.125 |
| Live data mask | 31.28 | 33.15 | 31.682 | 1.497 | 9.727 | 20.957 | 127.110 | 31.192 | 31.186 | 0.127 |
| Historical direct Wasm | — | — | 31.455 | 5.085 | 7.002 | 23.280 | 257.778 | 71.028 | 70.870 | 0.056 |
| Native V8 | — | — | 32.489 | 1.258 | 2.194 | 0.054 | 16.595 | 3.952 | 3.950 | 1.000 |

The selected variant beat the control midpoint in three of six groups. Paired time was +0.16% (−0.96% to +1.27%) and CPU +0.13%, within the variation of identical copies (−0.73% to +2.45%). For each block we divided the variant time by the mean of the controls and took medians within and across groups. There is no demonstrated warm speedup. The benefit is one reusable way to obtain the live JS payload for a typed consumer while retaining the original fallback.

The module grew by 565 bytes raw (3,006,082 to 3,006,647) and 146 bytes after O4 (2,975,500 to 2,975,646). Independent heap runs in two processes per variant measured 11,418,965 vs 11,420,437 bytes allocated per parse and 6,745,855 retained bytes per AST for both. Historical direct Wasm allocated 23,660,145 bytes, without a retention export. Native JS allocated 5,454,711 and retained 3,744,994 bytes per AST. These observations do not establish a memory benefit.

### Remaining work in generated code

In three separate instrumented warm parses, all 95,998 observed immediate i31 tests after the new reader succeeded. Of these, 95,927 fed a comparison with an exact signed i32 constant in the O4 module. This is profile evidence. A compiler can compare in the signed i31 arm, keeping the original conversion and comparison on the other arm with the same evaluated value. It must keep the original branch depths and possible coercion effects. Input observations alone cannot authorize an unconditional integer read.

The arm64 TurboFan dump for the saved reader has 336 bytes of machine instructions (84 instructions, 24 loads). For nextToken the caller still has 12,024 bytes in both builds, compared with 3,912 and 4,056 in two native JS compilations that inline readToken, skipSpace and four other functions. The caller still crosses a helper boundary. For parseSubscript we saw 45,304 bytes in both Wasm builds and 7,704 for V8 JS. These are static sizes, not frequencies.

Four profiling processes per lane collected 34,216 Wasm and 28,883 native JS samples separately from the benchmark. The new reader took 1.13% of Wasm samples directly. The general fused Get and ordinary own-property lookup still took 7.11% and 7.06% directly. Including callees, nextToken accounted for 42.82% of Wasm samples and 47.78% of JS samples. These shares overlap the helpers and cannot be summed with them. A larger opportunity is to carry receiver and layout proofs into callees so repeated reads need fewer checks and no extra call.

### Verification

- Raw and O4 matched 23/23 ASTs and 2/2 API cases each. Independently compiled tokenizer and parser streams matched all 41,890 entries in each build and rejected four deliberate mutations per stream.
- Both saved-value keys reached the direct and miss paths independently. Cases include negative zero, NaN, null, deletion and reinsertion, a mutating valueOf, reentrant getters and throws.
- Fifteen JS-environment binaries matched byte-for-byte, with 11 unchanged refusals. Typecheck, lint and compiler inventory passed. An independent static review found no blocking defects.
- All 19 targeted tests passed with Prepared validation in the receiver layout, compact record, live field and shared property suites.
- Adding the three files from [the single-pass call-site analysis](https://github.com/loopdive/js2/pull/8104) at `55866cdc670c3` yielded the same raw module byte-for-byte (SHA-256 `4ba9c701d5ca68af318a76b9aa4df1c200146022089c09a01197209369c6b26f`) and passed the 23 AST and two API cases.
- Across the scoped test262 manifest, all 755 official and six staging outcomes matched the parent, including errors, path checks, body reachability and verified byte lengths. Official cases had 520 passes (36 without entering the body), 148 failures and 87 compile errors. Staging had four failures and two compile errors. The test runner exited nonzero on the same baseline failures. This is a compatibility check on a subset. The key-specific tests and counter replays establish activation.
