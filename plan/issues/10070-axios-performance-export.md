---
id: 10070
title: "Measure Axios isAxiosError through the published helper export"
status: done
completed: 2026-12-27
created: 2026-12-27
assignee: ttraenkler/codex
priority: high
reasoning_effort: high
feasibility: easy
task_type: performance
area: benchmarks
language_feature: modules
goal: performance
related: [1032, 8054, 9800]
---

# Measure Axios isAxiosError through the published helper export

Both performance lanes for Axios 1.16.1 refused the root module at
`Http2Sessions_getSession`. The Node adapter imports `http2` and uses it in
`lib/adapters/http.js` at line 167. The driver calls only `isAxiosError`.
The original resolved program contained 144 files, including the adapter.

## Implementation Plan

- Change only the Axios performance spec in `tests/dogfood/npm-compat-perf-specs.mjs`.
  Resolve the default export of `axios/unsafe/helpers/isAxiosError.js` in both the
  native and Prepared drivers. Label the operation and subpath. Preserve the
  input, seed calculation, numeric result, loop and measurement policy.
- Keep the full catalog entry at `package/index.js`. Check its named export
  against the public helper by reference on the pinned package.
- In `tests/issue-10070-axios-performance-export.test.ts`, exercise the two real
  generated drivers. The existing inputs all yield zero. Run a separate control
  that supplies true and false at runtime, check both against the public Node
  export and validate the generated modules without imports.
- Run both official performance lanes separately on Node 25.9.0 with a 1 GiB
  old-space cap. Require measured rows, matching checksums and verified O4.
  Record results and the remaining scope of the package compatibility work.

## Evidence

All 88 regular files of the extracted package matched the catalog archive byte
for byte. The archive passed its SHA-1 and SHA-512 checks. The package exports
`./unsafe/*` as `./lib/*`. The public subpath therefore resolves to
`lib/helpers/isAxiosError.js`. Axios imports the default function there and
assigns it to the Axios object in `lib/axios.js` at lines 16 and 73. The root
re-exports it by name in `index.js` at lines 15 and 37. Node confirmed strict
reference equality, including the method on the default Axios object.

The resolved benchmark contains the helper, its two dependencies, the driver
and the typed entry. The static and dynamic driver bodies each match the old
body byte for byte after the import line. The compatibility catalog and its
full root compilation are unchanged. The missing Node adapter binding remains
a separate issue.

## Official measurements

Node 25.9.0, base `f044b0e13f6aa6` plus this change, one process at a time.
Both reports recorded `measured`, verified O4 and matching zero checksums.
Each process ran two warmups and nine alternating paired measurement rounds.
The relative speed is the median of the paired Node/Wasm time ratios.

| Input | Operations per round | Wasm ns/op | Node ns/op | Relative speed | Raw bytes | O4 bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Runtime seed | 2,253,966 | 65.163 | 3.671 | 0.05436× | 1,564,397 | 1,226,754 |
| Static URL | 3,276,375 | 66.592 | 2.024 | 0.03039× | 1,564,334 | 1,226,688 |

These are local timings of a predicate on an unmarked configuration object.
They say nothing about request throughput or adapter behavior. The separate
test supplies a marker with both boolean values and exercises odd batch sizes.
It does not enter the timing loop.

```sh
node --max-old-space-size=1024 --stack-size=4000 --import tsx scripts/generate-npm-compat-report.mjs --only axios --no-write --perf-only --lane standalone-dynamic --partial-output .tmp/verification/standalone-dynamic.json --lane-budget-ms 900000
node --max-old-space-size=1024 --stack-size=4000 --import tsx scripts/generate-npm-compat-report.mjs --only axios --no-write --perf-only --lane standalone-static --partial-output .tmp/verification/standalone-static.json --lane-budget-ms 900000
```

## Regression checks

The focused Vitest file passed all four cases on Node 25.9.0. The first
version combined all three compiles in one test and timed out. The final
file reports the export identity, each official driver and the independent
marker control separately, keeping a 180-second limit per compile. Every
generated module loaded with an empty import list. At seeds 0, 1 and 4381,
the three-call control returned 2, 1 and 1, agreeing with the public Node
export. Both unmodified workloads returned zero as expected.

## Final verification

All four focused tests passed after separating the three compiler cases. Both official measurement workers completed successfully in nine paired rounds with two warmups. The additional control exercised actual true and false outcomes.
