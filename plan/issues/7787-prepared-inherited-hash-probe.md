---
id: 7787
title: "Prove own-property absence across a bounded hash probe before reading inherited data"
status: done
sprint: current
created: 2026-12-04
updated: 2026-12-08
completed: 2026-12-08
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
goal: ir-full-coverage
related: [7682, 7725, 7740]
---

# Prove own-property absence across a bounded hash probe

In one Acorn 8.16.0 self-parse the source Get performed 5,413,503 reads. It read 3,937,085 own descriptors and 659,951 immediate-parent descriptors through its existing fast paths. Of the 816,467 general lookups, 321,216 reached an occupied slot after the home slot. Samples in this group most often requested parser methods such as `nextToken`, `skipSpace` and `curContext`.

## Change and scope

Continue probing the receiver's current hash table while an occupied string entry has a known content hash different from the requested key. A null slot proves the receiver lacks the key. Then check the immediate parent's live descriptor using the existing guards. A possible hash match, unknown hash, other key representation or exhausted bound takes the regular lookup with the original receiver. Tombstones never establish absence. Accessors and identity-only prototype gaps keep their existing handling.

On the same diagnostic module, bounds of 1, 2, 4, 8 and 16 left 816,467, 708,458, 539,642, 501,391 and 501,391 general lookups respectively. The implementation uses 8. Direct instrumentation of the two source-built raw modules confirmed the reduction from 816,467 to 501,391 on each of three self-parses. Uninstrumented builds supplied the timings below.

## Verification on the integrated compiler

Measured on 2026-12-04 with Node 25.9.0. The control was `cf94f941576332f7c30126a02b26f175b926bd1f`, the signed candidate `06db0f03053840e8d3f0a2cd7b267e25ad00a710`. Each order used 20 warmups and 48 interleaved blocks of two parses per lane. The published patch has the same production file as the measured candidate and is stacked on the inherited-data reader.

| Warm self-parse | Forward | Reverse |
| --- | ---: | ---: |
| Standalone WasmGC IR control | 144.28 ms | 127.45 ms |
| Standalone WasmGC IR candidate | 140.21 ms | 123.06 ms |
| Old direct standalone Wasm | 93.85 ms | 81.69 ms |
| Native Acorn JS on V8 | 4.68 ms | 4.20 ms |

The median paired wall-time reductions were 5.36% (95% block-bootstrap interval 2.79–9.63%) and 3.93% (1.17–5.98%). Parser-thread CPU decreased 5.48% and 3.47%. Compiling the candidate source took 120.01 s and offline O4 took 80.32 s. Candidate process/harness startup took 39.64 / 35.01 ms, V8 module compilation 17.34 / 12.90 ms, initialization 40.29 / 34.48 ms and first cold parse 806.88 / 656.59 ms. O4 grew by 14 bytes to 4,587,121 bytes. Its SHA-256 is `615fad45de73945e24a4e145752dafdb79645bab01bb8d13ffb2e02180b8e13d`.

Raw and O4 each passed all 23 exact AST comparisons, including Acorn's source. Both have zero imports, and the raw compiler reported zero abort bodies. The scanner, runtime and full-parser compatibility corpus produced 42/42 byte-identical pairs across default JS host, forced direct JS host and direct standalone. A focused regression exercises a parent read with multiple colliding keys, a displaced own getter beyond the probe limit, deletion and a subsequent inherited read. Both focused suites passed on the isolated PR base (45 tests) and on the integrated compiler (50 tests).

Regression test: `tests/issue-7725-hinted-own-data-get.test.ts`.
