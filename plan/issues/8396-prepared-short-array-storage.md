---
id: 8396
title: "Keep short standalone arrays inline until a dictionary is required"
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
related: [7682, 7983, 8362, 8536]
assignee: "ttraenkler/codex"
---

## Evidence

On the measured Prepared IR branch at 109991639d43, one warm self-parse of Acorn 8.16.0 creates 8,926 arrays. Even empty arrays start with a dictionary and a length descriptor. Previously, reducing the dictionary capacity increased growth and saved little retained space.

## Implementation Plan

Use one private subtype of the existing WasmGC object for initially empty arrays. Keep four element slots, the original prototype and the ordinary counters. Reuse the compact-record escape at table reads. Reconstruct the length property first and insert elements in order with the existing collision probe. Escape permanently on the first operation that requires ordinary descriptors. Preserve identity and clear all moved references.

Keep allocation, materialization and append guards in the WasmGC array lowering. Share the existing Array.push absence frontier, live prototype tests and array-method lookup. Do not duplicate the general descriptor engine or introduce another cache. Every guard must precede effects. A miss continues at the first unperformed operation. Do not enable this on host or open-world modules.

## Acceptance

- Prove activation with counters, and compare aliases, null, undefined, length changes, overflow, custom getters, inherited setters, read-only properties and prototype invalidation against Node. Preserve the existing forced-link negative control.
- On both raw and optimized binaries check the complete corpus ASTs, tokens, public API and runtime input changes. Measure allocation and retained bytes separately from timings and module size. Compare both variants to two identical controls, historical direct Wasm and native V8 in alternating groups.
- Check affected Test262 results, unchanged rejection of the retired JS-host mode, type checking, module budgets and independent adversarial review before release. Keep all proof plumbing explicit and local to the authenticated layout.

## Measurement on 22 December 2026

Node 25.9.0, unchanged Acorn 8.16.0 parsing its own source as an ES2025 module. The standalone IR binaries read the source at runtime. The historical direct artifact embeds it. Training inputs were esbuild and Axios. Each series used six groups of fresh processes, 48 warmups and 30 rotating blocks of two full parses per lane. Two identical controls measure run-to-run variation.

| Build | Source compile | O4 | Load or compile | Init | Input | Harness | Cold parse | Warm parse | Module bytes |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Parent 109991639d43 | 44719 | 44508 | 6.88 | 15.74 | 9.14 | 24.73 | 81.79 | 8.479 | 2190367 |
| Parent copy | — | — | 6.72 | 15.65 | 8.75 | 24.93 | 78.28 | 8.459 | 2190367 |
| Inline storage | 39234 | 47902 | 6.83 | 15.71 | 9.18 | 25.81 | 74.67 | 8.371 | 2192135 |
| Historical direct | — | — | 7.65 | 26.66 | embedded | 26.00 | 279.09 | 74.114 | 2925509 |
| Native V8 | — | — | 2.29 | — | — | 25.18 | 18.66 | 4.061 | 230975 JS |

Times are milliseconds. Compiler and optimizer times are single observations under variable load. Binaryen omitted its unsupported flatten pass in both builds. The integrated optimized binary matches the benchmark artifact by SHA-256, `4c1d1b58a7f98569727718a113f1e34e607d95e7aba5b79e5a5c78e44d998dc1`. Median paired time fell 1.38% with five of six groups faster. A second six-group series measured 8.724 ms versus 8.945 and 8.949 controls, 4.203 V8 and 76.827 direct. Adding speculative length and index reads took 8.727 ms and 684 extra bytes. Keep the simpler version.

Separate heap runs measured 8.61 to 7.93 MB allocated per parse and 5.70 to 5.41 MB retained per AST. The optimized binary grew 1,768 bytes. On instrumented raw Wasm, 8,924 packed allocations led to 3,253 materializations and 4,742 direct appends. Performance is still about 0.49 times V8.

Both raw and optimized binaries passed 23 exact AST comparisons, 41,890 tokens, two API cases and three runtime input switches with zero imports. All 47 pinned Test262 push and pop files reached verified IR on both revisions. Both had 46 passes and the same unsupported string receiver in `push/throws-with-string-receiver.js`. This is a scoped comparison. The JS host target was removed in #8057. Four sample compiles produced the same rejection on both revisions and identical default standalone bytes.

Adversarial review identified that enumeration forced a dictionary before the overflow assertion. The revised test performs the fifth push first and checks both boundary values. The code shares the live prototype checks and uses one canonical type scan.

Covered by `tests/issue-7983-compact-records.test.ts`. Landed with the combined Acorn stack of #7682.

## Superseded on 24 December 2026

This storage never reached main. The dense arrays of #8536 landed first. They keep the elements
of an array in a sequence on both backends, so the packed arrays of WasmGC and the passes tied to
their layout were removed when #7682's stack took over main.

Acorn 8.16.0 parsing its own source without a profile, Node 25.9.0 on x64, CPU time per parse, median
of four groups of 16 blocks: 20.5 ms with the packed arrays and 21.1 ms with the dense ones on
WasmGC. The module is 6 % smaller (1,828,730 against 1,952,251 bytes).
