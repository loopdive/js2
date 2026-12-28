---
id: 10260
title: Reuse checked indexed RegExp results in subsequent property reads
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: high
feasibility: hard
task_type: performance
area: ir, compiler
goal: performance
related: [7682, 10256]
---

## Implementation Plan

- Trace the result of a successful anchored word match through
  `regexp-indexed-alternatives.ts`, `regexp-test-probe.ts` and the
  actual use of the matched string as a computed key.
- Test faster dispatch of literal alternatives and see whether the
  current descriptor can be checked directly on a RegExp instance.
- Preserve own data, protocol, flags, inherited values, changed methods,
  source strings, aliases, legacy recording, getter ordering and exact
  UTF-16 equality on collisions. The indexed representation is private.
- Use the existing Prepared IR and WasmGC paths. Compare the clean
  callback + nested proof revision, isolated trials and combinations,
  with held-out Acorn 8.16.0 and duplicate controls.

## Acceptance

- Prove that the actual generated hot path uses fewer operations in
  the intended region. Check module size and hot native machine code.
- Confirm exact trees, tokens, API, mutation, replacement, Unicode and
  rejection/recovery behavior. Include negative witnesses for the new
  proof. Avoid code growth unjustified by the combined result.

## Experiments

Use the callback and nested receiver change as the control. Compile the
original Acorn 8.16.0 module on the Prepared standalone IR path with the
same esbuild and Axios training inputs. Supply the source separately at
runtime. Exclude input transfer for the warm self-parse. Counter copies
and validation builds are separate from all timed runs.

The first ten groups separated a direct lastIndex probe, a packed word
index with that probe, and the same index with the cached hash passed
to a later property read. Paired wall changes were +0.75%, -1.51%
and -3.57%, respectively. The second comparison removed the special
lastIndex probe and shared the existing substring constructor.

Eight groups, rotating order and byte-identical controls, 72 warmups
per copy, Node 26.15.1 on ARM64. Spread is median absolute deviation.

| Build | Median ± MAD (ms) | Thread CPU (ms) | Paired time / V8 |
| --- | ---: | ---: | ---: |
| Stock V8 | 7.240 ± 0.300 | 6.978 | 1.000 |
| Control | 9.858 ± 0.405 | 9.585 | 1.395 |
| Including the direct lastIndex probe | 9.779 ± 0.280 | 9.444 | 1.371 |
| Shared index and cached hash | 9.690 ± 0.327 | 9.457 | 1.341 |

The smaller implementation saved 2.96% paired wall time and 2.59%
thread CPU in eight of eight groups. The independent pairs of identical
control and candidate copies differed by -0.97% and +0.45% wall. The
extra lastIndex path did not earn its complexity. Retain the normal
live descriptor lookup and all checks for changed methods.

The optimized module grew from 1,279,685 to 1,280,426 bytes. The selected
16 TurboFan bodies grew from 164,268 to 167,376 bytes. Static stack
references rose from 12,681 to 13,031. The separately counted self-parse
went from 128,300,309 to 127,486,477 executed Wasm operations and from
679,877 to 673,553 direct calls. There were 2,004 indirect calls and
99,896 allocations in both builds. A scanned word has space for its
hash and slot hint, so equal allocation counts do not imply equal heap
use. A hit makes the string hash available, never the result of reading
a property. The live key and descriptor checks are still required.

## Verification

A fresh compile of the source changes reproduced both the raw module and
the measured optimized bytes. The raw, O3 and profiled O3 validation
modules each matched 23 exact trees, 41,890 tokens including EOF, two
API comparisons, three replacement cases and 361 mutations. The reuse
test checks exact hash writes after scans, a stale slot after deletion,
two distinct words with the same hash, long words and getter counts.
An exec-only fixture checks a long successful match and zero hash-loop
work on a subject longer than the whole pattern.

The follow-up CPU sample of 500 warm parses still attributes 18.1% of
20,790 samples to nextToken and 6.7% to updateContext. The shared input,
token and context checks remain a larger opportunity than refining the
hash loop again.
