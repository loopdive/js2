---
id: 7977
title: "Profile-guided inlining of guarded own-data reads at fused Prepared WasmGC property reads"
status: done
sprint: current
created: 2026-12-05
updated: 2026-12-15
completed: 2026-12-15
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
loc-budget-allow:
  # 2026-12-15: the opt-in `propertyReadProfiling` compile option needs its
  # type on CompileOptions and the collector on the package barrel (src/index.ts,
  # +7), and the Prepared standalone finalizer must pass the request and the
  # baseline fingerprint through (src/compiler.ts, +6). Both are the minimum
  # seam for a public option; the logic lives in src/backend/wasmgc/program/.
  - src/index.ts
  - src/compiler.ts
area: compiler
goal: ir-full-coverage
depends_on: [7793]
assignee: "ttraenkler/codex-acorn"
---

# Profile-guided inlining of guarded own-data reads

Follow-up of [#7793](7793-fuse-prepared-property-read-receiver-selection.md),
first opened as PR #7870 on the Acorn integration branch and carried onto main
after #7991 absorbed that branch.

## Implementation Plan

Target structure:

- `src/backend/wasmgc/program/property-read-profile.ts`: the profile format,
  its selection policy (`hotOwnDataSites`) and the host-side collector
  (`collectPropertyReadProfile`). One data contract, no module emission.
- `src/backend/wasmgc/program/inline-own-data-read.ts`: all module emission.
  `profileOwnDataReads` instruments or specializes the fused reader's call
  sites; with no sites it emits the same empty marker, so there is one emitter.
- `fused-property-read.ts` only hands its helper, fast path and the functions
  it rewrote to `profileOwnDataReads`, after main's numeric-consumer fusion, so
  the fingerprint binds the final uninstrumented module.
- Reuse: the probe is copied from the module's own authenticated reader, not
  re-implemented; the local-access predicate is shared from
  `src/wasm/model/instruction-walk.ts` (`isLocalAccess`).
- Quality criterion: no second marker emitter, no profiling branch outside the
  opt-in option, default output byte-identical.

Correctness criteria: the training and specialized modules run the fixture in
`tests/issue-7793-profiled-own-data-read.test.ts` with the same result as V8
(descriptor and prototype changes, colliding keys, primitive and callable
receivers, nullish diagnostics, a numeric consumer); a foreign profile is
rejected; the specialized module keeps the baseline export list.

## Profile-guided own-data read inlining

The Prepared standalone WasmGC compiler can train and specialize literal field reads. Compile with `propertyReadProfiling: { mode: "instrument" }`, instantiate the module, initialize it, and exercise a representative workload. Pass the resulting instance to `collectPropertyReadProfile(instance)` from the package entry point. The returned object is JSON-serializable. Recompile the same sources and options with `propertyReadProfiling: { mode: "use", profile }`. The profile is bound to the SHA-256 of the finalized uninstrumented module as emitted before wasm-opt and before any source-map section; with `optimize` or source maps on, it does not equal the shipped binary's hash.

The compiler selects at most 64 sites with at least 16 observed reads and a live own-data hit rate of at least 98%. It ranks eligible sites by successful reads. Each selected site copies the pure own-data probe from the module's actual property reader. The normal read handles misses with the original receiver and diagnostics. The training module exports its counters. The specialized module preserves the baseline export list. Omitting the option preserves the default binary. This option applies only to the Prepared standalone WasmGC route; on other routes it is ignored. The compiler barrel exposes the option and collector; the finalization driver supplies the baseline binary fingerprint.

## Result

On integration commit `257e3d7d842d` (Codex lane, 2026-12-05), the Acorn 8.16.0 self-parse trained 3,582 literal sites. The selected 64 sites accounted for 1,953,942 reads, including 1,953,932 own-data hits. Six fresh Node 25.9.0 processes, alternating order with 18 warmups and 18 paired blocks each, measured 1.48% less warm wall time (95% paired bootstrap 0.90–2.14% less) and 1.63% less thread CPU (0.72–2.42% less). This measures the training workload; workload drift can change that result. The O4 module grew from 2,867,011 to 2,874,522 bytes. Both raw and O4 matched the 23 reference ASTs. Not re-measured on current main.
