---
id: 8409
title: "Keep short array stacks dense across tail reads and mutations"
status: wont-fix
completed: 2026-12-24
sprint: current
created: 2026-12-22
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [8396, 8362, 7682, 8536]
assignee: "ttraenkler/codex"
---

## Evidence

In the optimized Prepared build at ec0cb4e2496b, one array accounts for 41,890 scanner tail reads, 4,950 pushes, 4,950 pops and 4,951 property insertions in a warm self-parse of Acorn 8.16.0. Two descriptor caches eliminated 97,032 and 116,124 scanner table loads but neither produced a repeatable speedup. Changing the storage instead cut the paired time by 3.18% across six groups and reduced allocation from 7.93 to 7.63 MB per parse. These are exploratory measurements.

## Implementation Plan

Extend the WasmGC packed-array representation in packed-arrays.ts with a private vector for arrays created with length one. A hole must remain distinct from all JavaScript values. Accept the first element only for a complete ordinary descriptor at index zero. Share dictionary reconstruction, live prototype validation and the append frontier with the existing packed representation. Preserve the same object on escape and clear moved references. Keep guards and writes in separate steps so a failed guard cannot repeat a user-visible operation.

Use the same dense tail proof in the generic tail helper and the profiled method inliner. Keep the existing method, receiver and descriptor checks. Reuse the ordinary own lookup for a stale prototype slot hint. Keep dictionary access outside the hot dense arm, with the original operation available on a miss. Select storage by representation and semantics alone.

## Acceptance

- Prove dense operations execute. Compare against Node for holes, null, undefined, overflow, length edits, aliases, inherited setters, own accessors, method replacement and reentry.
- Compare affected Test262 results with the exact parent. Check raw and optimized ASTs, tokens, API, input changes and standalone imports. Verify the default standalone and retired host boundary.
- Measure the full warm parse alongside identical controls, native V8 and historical direct Wasm. Separate compiler, optimizer, load, init, input, harness, cold parse, allocation, retained memory and module size.
- Keep layout and escape logic shared. Pass source budgets, focused tests and independent adversarial review before release.

## Complete parse on 22 December 2026

Acorn 8.16.0 parses its own unchanged source in ECMAScript 2025 module mode under Node 25.9.0, ARM64. Standalone Prepared IR loads the input at runtime. Historical direct Wasm embeds the same source. Only esbuild and Axios supply profile hints. Six fresh groups alternate direction with 48 warmups and 30 rotating blocks of two full parses per lane. Times below are milliseconds. Compiler and optimizer times are single observations under variable load. Both use the same O4 pipeline omitting Binaryen's unsupported flatten pass.

| Build | Source compile | O4 | Load or compile | Init | Input | Harness | Cold | Warm | Bytes |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Parent ec0cb4e2496b | 39234 | 47902 | 6.80 | 15.55 | 9.19 | 25.82 | 78.65 | 8.786 | 2192135 |
| Parent copy | — | — | 6.77 | 15.49 | 8.92 | 27.04 | 74.55 | 8.696 | 2192135 |
| Dense stack | 53487 | 44088 | 6.72 | 15.75 | 8.83 | 25.69 | 76.91 | 8.622 | 2193208 |
| Historical direct | — | — | 7.42 | 26.39 | embedded | 25.53 | 284.73 | 76.869 | 2925509 |
| Native V8 | — | — | 2.36 | included | — | 25.12 | 18.75 | 4.176 | 230975 JS |

Compared with the midpoint of the two controls in each block, the median paired time fell 2.47% with five of six groups faster. The two individual comparisons were −3.11% and −2.29%. The result is 0.491 times V8 speed. No clear cold improvement. Separate heap runs measured 7.93 to 7.63 MB allocated per parse with 5.41 MB retained per AST on both builds. The optimized module grew by 1,073 bytes. Its SHA-256 is `d54071eb39f2dccfcc1e70db1cc897e91d4633c94aa3d9d08ed425fe66926b29`.

The raw and optimized binaries matched all 23 ASTs, 41,890 tokens, two API cases and three runtime input switches. Both have zero imports. The raw report lists no abort bodies. The scanner read all 41,890 tails from the vector on both cold and warm parses. Warm dynamic counts include 4,951 direct appends and 4,950 direct removals overall. The scanner's ARM64 body grew from 17,280 to 17,384 bytes.

All 47 pinned Test262 push and pop cases reached verified standalone IR. Verdicts and source hashes match the parent, including the sole failure in `push/throws-with-string-receiver.js`. This is a scoped run. Four default standalone examples preserved their bytes and the retired JS-host option produced the same rejection. Mutation controls cover holes, null, aliases, overflow, length edits, inherited setters, a method getter, a receiver getter with changing results and descriptor replacement.

Covered by `tests/issue-7983-compact-records.test.ts`. Landed with the combined Acorn stack of #7682.

## Superseded on 24 December 2026

This storage never reached main. The dense arrays of #8536 landed first. They keep the elements
of an array in a sequence on both backends, so the packed arrays of WasmGC and the passes tied to
their layout were removed when #7682's stack took over main.

The measurement is in #8396.
