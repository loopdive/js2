---
id: 10608
title: Finish a guarded one-value iteration after its body
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
sprint: current
goal: performance
related: [10084, 10588]
assignee: "ttraenkler/codex-astra-single-step"
---

## Problem

The existing single-value pass removes array construction but the common
one-value case still visits the full iterator step twice. The npm Acorn
recursive walk opened 161414 such records in 165775 inner walks per parse
in a separate diagnostic on an earlier integrated build.

## Implementation Plan

Use the single-value proof in src/ir/passes/single-value-iterations.ts
and the existing realm guard in src/ir/program/dynamic-iterator-record.ts.
Inspect the actual loop before specializing its normal entry or backedge.
Keep protocol fallback and abrupt completion semantics including IteratorClose.
Extend tests/issue-10084-single-value-iteration.test.ts with changes to
the iteration methods, reentry and early exits. Check the optimized module
and ARM64 code. Measure the complete npm Acorn parse and node count on
Native, Linear and WasmGC from a common preparation, with Node and Bun AOT.
Retain only a supported improvement over an identical-build control.

## Decision

Keep the separate straight-line arm in late IR expansion. The existing
realm guard has selected a nonescaping single-value iterator. Before
expanding the step, require the exact condition, one value read and both
close handlers on the same record. Copy small simple bodies under the
per-function CopyBudget. Rename values, fork allocation identities and
share slots with the surrounding handlers. Set done only on normal
completion. Nested control flow, jumps, suspension and extra uses retain
the general step. This works with the whole-block reduction from #10582.

An earlier jump from the update failed verification because the loop
label only scopes its body. The valid post-test saved one step, but its
paired native time of 0.9805 relative to baseline was within drift of
the byte-identical copy at 0.9732. A separate arm bypasses both steps.
The count of loop tests fell from 335,650 to 12,822 per parse. There
are still 161,414 straight-line executions. Calls at the inner site to
Linear function 1706 fell from 165,775 to 4,361 per parse in separate
diagnostics over 40 parses. ARM64 function 426 grew from 8,232 to
9,568 bytes with 151 to 206 stack references and 308 to 365 conditional
branches. Its frame stayed at 368 bytes. Total optimized Linear grew by
97 bytes and WasmGC by 75 bytes. The native executable shrank by 192 bytes.

## End-to-end evidence

Upstream js-runtimes npm Acorn at 3e3bab3d575dad4dfdfb649b2f6feac3ee8ead06.
Acorn 8.19.2 parses its source and counts AST nodes recursively, 20
times per call. This is separate from the external 8.16.0 parser test.
Use the upstream bundle, the upstream sample procedure and its checked
answer of 5 48669557. One Prepared-IR per variant supplies WasmGC, Linear
and Native at O3. The native build takes the Linear module unchanged.
No profiling or counters during timing. Node 25.7.0, Bun AOT 1.5.0,
Apple M5 Max. Twelve rounds per series, fresh processes, alternating
order. Median second call in ms and median paired time ratio to 3700aada43.

| Series and variant | Native | Linear | WasmGC | Native ratio | Linear ratio | GC ratio |
|---|---:|---:|---:|---:|---:|---:|
| 1 baseline | 253 | 288 | 388.5 | 1 | 1 | 1 |
| 1 separate arm | 233 | 284 | 399.5 | 0.9086 | 0.9743 | 1.0204 |
| 2 baseline | 224 | 258 | 355.5 | 1 | 1 | 1 |
| 2 separate arm | 203.5 | 250 | 354 | 0.9103 | 0.9669 | 0.9831 |
| 2 collector #10598 | 218.5 | 240.5 | 361.5 | 0.9754 | 0.9343 | 1.0042 |
| 2 both | 196 | 232 | 355 | 0.8767 | 0.8994 | 0.9944 |

Native won 23/24 pairs alone. Linear won 17/24. No stable WasmGC
change. The identical controls in series 2 were 1.0000, 1.0019 and
1.0057. The combination won 12/12 on both Native and Linear. Against
the collector alone the additional change won 11/12 and 12/12 there.
In series 2 Node took 148.5 ms and Bun AOT 131 ms. Combined native
time was 1.318 times Node and 1.502 times Bun. Both calls in all 372
processes matched. The output check covers the aggregate only. Exact
ASTs and tokens remain unverified in this run. No thread CPU or compilation-time measurements here.

The first version imported a pass helper outside the ir-program layer.
Move the one forkAllocInInstr implementation next to the registry and
use it from all existing callers. Keep the same inventory and rules.
A fresh build on 05c011eb7c with source sites preserved and #10582
integrated produced byte-identical WasmGC and Linear modules and
identical ARM64 text to the timed separate arm in series 2.

## Local checks

174 tests passed in 11 files including the iterator protocols, reentry,
abrupt completion, integer loops, allocation identities, small inlining
and enumerable number reductions. TS7, formatting, lint, inventory,
code size, coercion, oracle and dead-export checks passed. The separate
complete architecture check still reports unfinished migration paths.
No full local Test262 run.
