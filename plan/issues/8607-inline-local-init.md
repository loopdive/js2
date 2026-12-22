---
id: 8607
title: "Skip unobservable local resets when inlining profiled Wasm calls"
status: done
completed: 2026-12-22
sprint: current
created: 2026-12-22
priority: high
horizon: m
feasibility: medium
task_type: performance
area: ir
goal: performance
related: [8428, 8430, 8603]
assignee: "ttraenkler/codex"
---

# Skip unobservable local resets when inlining profiled Wasm calls

## Implementation Plan

A copied Wasm function shares its scratch slots across visits to the same
call site in a loop. The inliner currently initializes every defaultable
slot on every visit, even if the body overwrites it before reading it.

- Reuse the cold arm control flow and backwards liveness analysis on
  bounded inline targets. Preserve entry values whenever any path can
  observe them, including paths omitted by training.
- Keep parameter evaluation, definite assignment of non-null references,
  and conservative behavior for unsupported control flow.
- Test both sides of branch joins and exits from nested blocks at reused
  call sites. Compare validated profiled output on both standalone backends
  with native JS and the historical direct Wasm parser.

## Verification

76 focused tests passed across seven suites. The two new cases check
the emitted resets and the behavior of reused slots. One takes a branch
that was never taken during training.

Acorn 8.16.0, unchanged ES2025 module self-parse on Node 25.9.0, ARM64.
Use the O4 modules built at eab8e6d9cd, profile on esbuild and axios,
then apply hot call inlining, typed branches and cold outlining with
the parent and this change. Each output passed 23 full AST comparisons,
41,890 tokens, two API checks and three replacements. Both separate
mutation modules passed all seven cases. No Wasm imports.

Six groups with 32 warmups and 24 rotating blocks of two parses per lane.
Times in milliseconds are medians of group medians. Loading covers module
compilation or JS import. The historical direct module embeds the input.

| Lane | Read/hash | Load | Init | Input | Harness | Cold | Warm | Bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Linear parent | 1.93 | 2.22 | 10.67 | 10.54 | 26.10 | 59.72 | 14.75 | 2971137 |
| Linear new | 1.88 | 2.21 | 10.31 | 10.02 | 26.29 | 56.81 | 14.79 | 2962667 |
| WasmGC parent | 1.59 | 7.18 | 19.91 | 10.92 | 27.22 | 78.91 | 16.58 | 2324385 |
| WasmGC new | 1.58 | 7.24 | 20.47 | 10.88 | 26.62 | 79.86 | 16.66 | 2314095 |
| V8 | 0.55 | 2.33 | 0 | – | 26.04 | 20.06 | 4.30 | – |
| Direct | 4.53 | 7.79 | 28.44 | – | 26.09 | 316.07 | 76.11 | 2925509 |

The shared Linear build took 30.80 s in the compiler and 28.95 s in
Binaryen, GC 31.03 and 28.64 s. Binaryen omitted flatten for try_table.
Single profile runs including validation took 1.34 and 1.48 s for Linear,
1.76 and 1.96 s for GC. The two modules shrink by 8,470 and 10,290 bytes.
Paired warm time changed by +0.18% and +0.17%. Both 95% group bootstrap
intervals include zero. No warm speedup claimed.
