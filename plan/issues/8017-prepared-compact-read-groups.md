---
id: 8017
title: "Share compact receiver checks across consecutive literal field reads"
status: in-progress
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7983, 8015]
assignee: "ttraenkler/codex"
---

# Share compact receiver checks across consecutive literal field reads

## Evidence

On 16 December 2026 the full standalone Prepared compiler with [checked key hashes](https://github.com/loopdive/js2/pull/8097) produced O4 digest `4cfd946b747ebd8b920f4913b732f1c6e9f66006833e79360dd481aef7456203`. In a full warm Acorn self-parse, 52,014 of 52,150 overlapping adjacent read pairs found both keys on live compact records. A diagnostic rewrite of four groups with profiled positions guarded 94,877 reads across 42,864 visits. The whole-parse paired time change was −1.18% and −1.36% in two orders, six process groups each. Those are diagnostic results, not a forecast for the regular compiler.

One group with 32,550 visits was already consecutive before O4. The constructor selection pass already sees both literal keys in insertion order. Use this evidence as a prediction only. No training run or application-specific knowledge should be required.

## Implementation Plan

1. In `src/backend/wasmgc/program/compact-record-sites.ts` retain the ordered distinct literal keys of small constructors already selected for the compact representation. Feed predictions into `src/backend/wasmgc/program/compact-records.ts`. Predicted positions must never authorize a read.
2. Share the existing live record checks from `src/backend/wasmgc/program/compact-record-access.ts`. In `src/backend/wasmgc/program/compact-record-reads.ts` recognize adjacent fused literal reads with an unchanged receiver. Before any assignment check representation, materialization, flags, realm and every exact key in the predicted position. Load the live values directly on success. On any failure run the entire original sequence once in order, preserving diagnostics. End a group on any other instruction or receiver reassignment.
3. Exercise hits, changed layouts, getter effects and ordered exceptions in `tests/issue-7983-compact-records.test.ts`. Verify the regular standalone build, full AST and API, token and mutation comparisons, scoped test262 verdicts and byte-identical JS environment. Compare raw and optimized bytes, native code and full warm time to a duplicate control, historical direct Wasm and native V8. Check the composition against the predecessor and keep phase times separate.
