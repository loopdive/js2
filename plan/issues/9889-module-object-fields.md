---
id: 9889
title: "Reuse bound module object values across Prepared functions"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: refactor
area: ir
goal: ir-full-coverage
related: [7682, 7997]
---

## Implementation Plan

Use the slot plan in src/backend/wasmgc/program/module-field-reads.ts
and the existing checked binder and reset logic in
src/backend/wasmgc/program/module-field-storage.ts. Derive a typed
projection for repeated object comparisons. Retain the descriptor
storage for ordinary consumers. Separate the write proof from dispatch
in src/backend/wasmgc/program/module-object-fields.ts. Reuse literal
store provenance and the instruction graph visitor. Remove the duplicate
descriptor walks on hits. Keep a single source of truth for dynamic reads.

Verify invalidation on unknown writes, aliasing, replacement, deletion,
descriptor changes and reentrant callbacks. Compare emitted code and
paired warm runtime input against the same base and V8. Require exact AST,
tokens, mutation parity and a net benefit before release.

## Result

A checked binding supplies one nullable object reference per eligible
comparison slot. An alias write retires every projection of the affected
descriptor. After replacement the original live descriptor serves reads
until another binding. A reset of the module variable clears its slots.
A primitive still hits its descriptor. If storage selection declines,
the original comparison retains its local fallback. The rewrite shares
the bottom-up instruction graph visitor with the other projections.

Eleven focused tests passed, including separate alias hits, getter
reentry, root replacement and repeated primitive reads. Both the
standalone change and the combination with #9612, #9621, #9630 and
#9635 matched 23 ASTs, 41,890 tokens including EOF, two APIs and 534
mutation cases before optimization, after O3 and with profile guidance.
Four existing setPrototypeOf cases remain outside that matrix.

For one warm Acorn 8.16.0 self-parse with external profiles, the change
against main removes 132,328 reference tests and 289,824 field reads
at the cost of 26,986 more direct calls. Net work falls by 251,876 Wasm
operations. The corresponding profiled module shrinks from 1,691,073
to 1,690,890 bytes. O3 without late branch PGO grows from 1,520,776 to 1,523,167.

Across 18 paired groups on ARM64 with Node 26.15.1, the standalone
difference against main was within control noise. With the four other
changes the incremental wall time fell 1.74% (0.88 percentage points
MAD), with lower medians in 17 groups. Thread CPU fell 1.45%. The
full combination took 5.376 ms against 3.348 ms on stock V8. The paired
factor was 1.595 with MAD 0.026. These local results use esbuild and
Axios training. The self-parse was held out.
