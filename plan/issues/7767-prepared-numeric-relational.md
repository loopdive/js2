---
id: 7767
title: "Reuse proven Number payloads in Prepared relational comparisons"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-03
updated: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7684
depends_on: []
related: [7354, 7724]
assignee: "ttraenkler/codex"
---

# #7767 — Reuse proven Number payloads in relational comparisons

Prepared already knows the original SSA value behind a Number box. Use that
value for ordered comparisons. When the second operand still has a dynamic
type, test its Number tag and unbox it once on the numeric path. Preserve the
existing conversion logic on a miss, including the order of operand coercion.

## Acorn self-parse, 2026-12-03

Measured on Apple M4 with Node 25.9.0. The baseline was the Session B Acorn
integration build including PR #7804. The candidate changed only the comparison
builder. Both O4 standalone WasmGC modules reproduced V8's full syntax trees
for all 23 inputs. The timing input was Acorn 8.16.0's own 230,975-byte source.

Four processes ran seven warmups and 18 interleaved four-parse blocks each,
balancing which binary ran first. Across 72 blocks, median paired elapsed time
fell 6.01% (95% bootstrap interval 4.31–8.13%) and parser-thread CPU time fell
6.38% (4.89–8.54%). Candidate warm process medians ranged from 202.4 to
222.4 ms, old direct from 85.9 to 93.4 ms, and V8 JS from 4.19 to 5.15 ms.
These parse timings exclude compilation, harness setup and the first parse.

On a separate instrumented self-parse, numeric unbox calls fell from 2,669,558
to 2,185,000. The candidate O4 module grew from 8,287,695 to 8,298,839 bytes.
The candidate raw compile took 361 s and the separate optimizer took 188 s.

## Correctness

The legalization tests check both operand positions and the two-Number case
using a noncommutative operator. Integration controls exercised coercion and
BigInt fallback. A targeted replay of 20 original Test262 files gave 16 passes
and four matching compile errors on both builds. The full-parser timings
describe the integration build. This targeted replay gives no new edition score.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7805 (`3feb07b4a3`, 2026-12-04).
