---
id: 10585
title: Reuse the checked prototype walk for reads on primitive values
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7756, 8092, 10189, 10206]
assignee: "ttraenkler/codex-astra-primitive-misses"
---

## Problem

After selecting a primitive's property base the fused reader tests only its own data.
It then repeats the lookup even when the ordinary reader could prove absence on the live chain.
In a diagnostic profile of the earlier Acorn 8.19.2 linear artifact on December 30,
143 of 1,459 samples in the benchmark wrapper were under the fused read of a child’s type.
The source census found 121,644 truthy primitive receivers in 155,014 such reads per parse.
These are opportunities. No speedup is assumed on the implementation base 176baa2ebc.

## Implementation Plan

- In `preparePropertyReads` in `src/backend/wasmgc/program/fused-property-read.ts`,
  use the existing authenticated ordinary-data and absence block on the selected base.
  Preserve the evaluated receiver, error point and slow continuation. Use no retained data
  from an earlier read across mutations or callbacks.
- Remove the truncated copy in `inline-own-data-read.ts`. Keep one implementation of the
  prototype walk, including its collision, exotic object and partial realm checks.
- In a focused Prepared test compare results with Node before and after mutations, including
  getters, exceptions, and a changed prototype. Count actual slow lookups separately on a
  diagnostic copy. A complete performance result requires the real uninstrumented workload.

## Local checks

The fused helper saves the receiver before the kind test, chooses the base exactly once
and runs the original getter body with all locals remapped. This removes the second
own-only probe and the analysis of whether the first block used the receiver.
The getter can read inherited data or prove an ordinary chain lacks the key. An
uncertain hash, accessor or exotic object retains its original continuation.
No proof outlives a read, so later code can freely change the chain.

With Node 25.7.0 and the unoptimized Prepared fixture in
`tests/issue-10585-primitive-property-misses.test.ts`, the 120 missing reads on
numbers and the mutation checks together give these counts. Each diagnostic copy
ran only after checking the original binary against the JavaScript result.

| Build | WasmGC bytes before counters | Base selections | General built-in lookups |
| --- | ---: | ---: | ---: |
| 176baa2ebc | 73,826 | 132 | 143 |
| Candidate | 73,716 | 132 | 23 |

The focused fixture passed on WasmGC and linear memory. It checks shadowing,
deletion, a root getter with a strict primitive receiver, a throwing getter and a
null receiver. A separate attempt to change the parent of Number.prototype using
Object.setPrototypeOf traps in `__js_value_unsupported_at` on both builds.
The existing string-method probe count in `tests/issue-8092-prepared-normalized-data-reads.test.ts`
also differs from its expectation on both builds (two hits and two misses in
the self-replacing getter case, one of each expected).

The focused Vitest run passed all 35 tests in the shared property base,
prototype walk, partial built-in and primitive miss suites (7756, 10189,
10206 and 10585). TypeScript 7, Biome lint, Prettier and git diff checks passed.
The string-method probe count above is from a separate run.

## Acorn measurement

On December 30, the runtimes.js.org Acorn 8.19.2 driver ran 20 full self-parses
with recursive traversal via `Object.values` per invocation on macOS ARM64.
For each variant on 176baa2ebc one Prepared compilation produced all three targets
at optimization level 3. Native consumed the same linear module.
The table reports warm wall time in ms (median ± median absolute deviation)
from the second invocation in each fresh process. Process order rotated and
reversed. Paired changes use the median of per-round ratios. Builds ran
concurrently, so these short series are tentative.

| Target | Base | Change | Paired time change | Faster pairs | Bytes before → after |
| --- | ---: | ---: | ---: | ---: | ---: |
| Native | 292 ± 11.5 | 281 ± 12 | −3.5% | 5/6 | 4,108,912 → 4,108,912 |
| Linear Wasm | 397 ± 16 | 318.5 ± 13.5 | −15.5% | 4/4 | 2,586,344 → 2,586,123 |
| WasmGC | 556 ± 46.5 | 582.5 ± 113.5 | +1.9% | 2/4 | 2,320,325 → 2,320,183 |

Node 25.7.0 and Bun 1.5 AOT took 192 and 167 ms respectively in the native
series, 189.5 and 161.5 ms in the Wasm series. The 48 measured processes
including these references all matched the cold and warm checksum `5 48669557`.
WasmGC ranged from 469 to 1,114 ms with the change, with no clear advantage.
The workload is distinct from the Acorn 8.16.0 parser-only benchmark.

## Review

Independent adversarial review found no blockers. The regression test now
also bounds selections below twice the number of repeated misses to catch a
duplicated normalization. The two focused cases passed again after updating
to a2237f4859. Test262 was left to the queue.
