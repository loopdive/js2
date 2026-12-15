---
id: 7997
title: "Share validated data fields across Prepared reads of the same owner"
status: in-progress
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7981, 7983, 7984, 7995, 7996]
assignee: "ttraenkler/codex"
---

# Reuse a proven own field without freezing its value

## Evidence

On 2026-12-15 the standalone Acorn 8.16.0 self-parse with the [helper layout change](https://github.com/loopdive/js2/pull/8063) still entered the fused reader 1,647,737 times. Two objects accounted for 422,984 and 349,668 reads. A fresh emission matched the original raw binary and the instrumented build passed all 23 AST and both API cases. A hash-derived first bucket would hit 842,979 reads. The existing mutable hint already hits 1,143,965, and trying both adds only 209. Optimizing the hash again would leave the repeated work around those reads.

The integrated optimized module on main e6a7249495d4 plus the helper change spent 14.23% of 16,933 CPU samples in the reader itself and 24.64% including its callees. These are inclusive and exclusive views of the same work. They do not predict the speedup.

## Implementation Plan

1. Trace the physical receiver definitions and immutable literal keys that feed actual remaining reads. Reuse the closed-module checks and structural writer audit in `src/backend/wasmgc/program/receiver-layout.ts`. Choose a bounded representation for stable owners in an adjacent module, using observed reach to choose between local reuse and direct fields attached to a proven owner. Do not retain arbitrary user graphs in a global cache. Never match source names, key spellings or benchmark inputs.
2. On the first eligible read validate an own data cell against the actual receiver and key. For repeated reads reuse only the proof that remains valid. Read the value live. Handle growth, deletion, reinsertion, descriptor changes, reentrant mutation and replacement of a receiver. A miss or unsupported representation must resume the original operation once, with its receiver, key and diagnostics. Keep lazy compact objects lazy. Reject unsupported module shapes before rewriting.
3. Exercise hits, invalidations and ordinary continuations in compiled fixtures, including inherited accessors, abrupt completion and a new receiver at the same site. Verify the default standalone projection and unchanged JS environment. Check targeted test262 verdicts across affected editions and use the queue for the full differential.
4. Compare the combined compiler to the same base, a duplicate control, V8 and the direct path on unchanged Acorn. Check AST, token and API equivalence before timing. Report compiler, module, initialization, harness, cold and warm times and artifact size separately. Evaluate the proof as a building block as well as an isolated speed change. Document coverage and costs even if the change is below timing noise.
