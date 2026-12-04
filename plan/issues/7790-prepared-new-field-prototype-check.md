---
id: 7790
title: "Prove inherited absence when initializing ordinary object fields"
status: in-progress
sprint: current
created: 2026-12-04
updated: 2026-12-04
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
goal: ir-full-coverage
related: [7354, 7725, 7787]
---

# Prove inherited absence when initializing ordinary object fields

On the measured Acorn compiler at `3f248ea03402`, each self-parse takes 220,233 general descriptor lookups after an own-property miss in OrdinarySet. The Node constructor accounts for 97,404 and DestructuringErrors for 36,260. All their writes missed their receiver's own storage. Three profiles of 32 warm parses each attributed 4.70%, 4.71% and 4.70% of all CPU samples to these two constructors inside the setter. These sample shares include inherited lookup and property definition.

After a confirmed own miss, authenticate the target as the same ordinary object whose storage was queried. Read its current parent and the current property table of each parent. Reuse the bounded hash probe in #7787. A null slot after a run of unequal known hashes proves absence on that object. The first possible match, unrecognized representation, special object flag, String wrapper or exhausted probe takes the general descriptor lookup. The existing definition on the original receiver owns allocation, extensibility, field order and table growth. The implementation uses no negative cache.

## Correctness

- Exercise a setter which installs the next field's inherited setter during construction. Check its receiver and the order of the resulting own fields.
- Check inherited writable data and inherited read-only data, including two distinct names with the same full hash and a deleted then redefined setter.
- Run the existing inherited-read tests against the extracted shared hash probe.
- Replay the integration compiler's raw and optimized binaries against all 23 pinned Acorn cases. Both agree with the JavaScript AST on every case.
- Compare the public port with its immediate parent on 44 unmodified Test262 cases. Individual verdicts and error signatures agreed in all 44. There were 20 verified Prepared Standalone WasmGC passes, six runtime failures and 18 compilation errors on either side.
- Compare default JS-host, forced-direct JS-host and direct standalone outputs on the same fixtures, including Acorn. All 42 binaries matched the measured baseline.

## Measurement

The integrated measurement compares baseline `3f248ea03402` with signed source commit `fd7852e8eddd` and uses Acorn 8.16.0, Node 25.9.0, Binaryen O4 with names preserved, 24 warmups per lane and 60 rotating paired blocks in each order. The self-parse returned 422 statements. Three independent counter deltas on each O4 module showed 220,233 general write lookups before the change and 16,920 after it.

| Median warm self-parse (ms) | Forward | Reverse |
| --- | ---: | ---: |
| Prepared baseline | 131.45 | 125.54 |
| Prepared candidate | 123.23 | 125.20 |
| Old direct Wasm | 91.10 | 91.26 |
| Native V8 | 4.73 | 4.89 |

The median paired wall-time changes were −5.12% (95% bootstrap interval −7.75% to −2.84%) and −1.80% (−4.09% to −0.21%). These paired estimates compare samples from the same block. In reverse order the parser-thread and process CPU intervals include zero. A two-lane repeat under greater load had changes of +0.79% (−12.16% to +12.70%) and −12.94% (−20.25% to +1.51%). Both intervals include zero. The initial prototype which skipped only the receiver's redundant lookup had wall-time intervals crossing zero in both directions.

An independent four-lane repeat after the local validation finished used 80 paired blocks in each order. The baseline and candidate wall medians were 114.74 and 110.75 ms forward, then 116.75 and 114.75 ms reverse. The paired changes were −2.20% (−3.57% to −1.03%) and −1.96% (−4.15% to −1.02%). Direct Wasm took 80.72 / 83.89 ms and V8 took 4.52 / 4.58 ms.

| Phase (ms, forward / reverse) | Prepared baseline | Prepared candidate |
| --- | ---: | ---: |
| Process and harness startup | 27.64 / 28.54 | 26.88 / 34.49 |
| Wasm module compilation | 12.11 / 12.35 | 12.08 / 11.93 |
| Instantiation and initialization | 26.38 / 28.11 | 24.33 / 27.86 |
| First parse | 536.37 / 625.32 | 546.88 / 567.46 |

The pinned Acorn source has SHA-256 `efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f`. The optimized baseline has SHA-256 `8df069b7e06ce342200db277771257a2d6bfa293ad8132795ec06741d4356cf4` and measures 4,587,882 bytes. The optimized candidate has SHA-256 `8d0d9bd4702c9519a230623d985852d4f783faa3fda93b690fe82682bfd4ff8c` and measures 4,588,109 bytes, an increase of 227 bytes. Each source was compiled once, in 322.28 s and 127.42 s under different loads. The candidate's O4 pass took 92.21 s.
