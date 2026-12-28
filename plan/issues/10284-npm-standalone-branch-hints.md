---
id: 10284
title: "Use regular standalone branch hints in npm measurements"
status: done
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
area: benchmarks
goal: performance
related: [6742, 7682, 8054, 9752]
---

# #10284 — Use regular standalone branch hints in npm measurements

## Problem

The npm report calls the optimizer with the level, name policy and timeout.
It omits the static branch hints that ordinary standalone builds request.
The two builds can therefore execute identical Wasm instructions with
different native code layout. The report needs the same untrained policy.

## Implementation Plan

In scripts/generate-npm-compat-report.mjs pass the target chosen by
buildPreparedLaneBinary to optimizeStandaloneLaneBinary in
scripts/lib/npm-compat-opt-budget.mjs. Resolve the
standalone options with the compiler's requestedOptimization for each
attempt. Keep the existing LLVM lane, code generation, optimization
budget, warning policy, checksum and external runtime inputs intact.

Verify the options on a timeout and retry. Compare emitted modules with
and without the hint section. Measure the full Acorn parse in fresh
processes with paired controls. Check the real npm driver, two other
packages and the independent semantic driver. Keep training separate
from the reported default.

## Results

The generator now chooses the target once for compilation and budgeting.
The budget helper owns the real optimizer call and resolves the compiler's
static WasmGC policy at the level actually attempted. The linear lane
keeps its previous options. Loading the optimizer only for a real attempt
keeps the plain Node budget and receipt helpers independent of a TypeScript
loader. The report describes the untrained policy.

To reproduce the local npm check on Node 26.15.1 with Binaryen available,
run the following for acorn, clsx and cookie. Keep the report and binary
paths separate for each checkout and package.

```sh
node --import tsx scripts/generate-npm-compat-report.mjs \
  --only acorn --perf-only --no-write --lane standalone-dynamic \
  --partial-output /tmp/npm-acorn.json --inspect-binary /tmp/npm-acorn.wasm
```

All three ran at verified O4. Acorn omitted Flatten under the existing
br_on_non_null policy. Removing the custom branch section restored
the previous module byte for byte in every case.

| Package | Checksum | Bytes before | Bytes after | Static hints |
| --- | ---: | ---: | ---: | ---: |
| Acorn 8.16.0 | 422 | 1,116,517 | 1,158,840 | 10,300 |
| clsx | 14 | 74,749 | 76,677 | 480 |
| cookie | 1 | 75,145 | 77,486 | 587 |

### Full warm parse

On ARM64 with Node 26.15.1 and stock V8, pass all 230,947 UTF-16
units of the unchanged Acorn module to the instantiated parser, then
time complete parses with ECMAScript 2022 and module mode. Use a fresh
process per lane, including a byte-identical duplicate of each lane,
in ten groups with alternating direction. After 72 warmups, discard
20 balanced blocks and measure 20 more with two parses per lane per
block. Check 422 statements on each call. Ratios are medians of
per-group paired medians. MAD is median absolute deviation.

| Lane | Wall ms | Wall MAD ms | Thread CPU ms | Wall / V8 |
| --- | ---: | ---: | ---: | ---: |
| Stock V8 | 7.230 | 0.195 | 7.076 | 1.000 |
| Previous npm settings | 14.464 | 0.343 | 14.212 | 2.015 |
| Static hints | 13.713 | 0.293 | 13.280 | 1.896 |
| Separate experiment with trained directions | 12.004 | 0.308 | 11.728 | 1.659 |

Static hints reduced paired wall time by 5.47% (MAD 1.54 percentage
points) and thread CPU by 5.26% (MAD 1.24 points), winning all ten
groups. The before and after Wasm copy differences were +0.43% and +0.38%.
The generated module grew 3.79%. The shorter, independently calibrated
report run can differ. Two such runs on the identical module measured
0.471 and 0.488 times Node speed. These are local results. The trained experiment
used esbuild and Axios only and is outside the report policy.

The executable still performs 128,923,860 Wasm operations. Across the
six most frequently executed functions by instruction count, TurboFan
emitted 51,356 vs 51,496 bytes, 2,188 vs 2,177 branch sites, 3,556 vs
3,607 static stack references and the same 839 direct and four indirect
call sites. These static counts cannot establish a branch miss rate.

The separate semantic driver passed 23 exact AST comparisons, 41,890
tokens through EOF, two API cases, three input replacements and 361
mutation checks at each of raw, O4, O4 with static hints and O4 with
trained hints. The latter checks cover 24 callback, 70 method, 36 AST
and 231 token property cases. The npm driver itself checks only its
probe and result checksum. The five focused Vitest files passed 114
tests, including inspection of emitted hints at O4 and budget-lowered
O2 and a timeout retry on both targets.
