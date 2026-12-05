---
id: 7793
title: "Fuse receiver selection with Prepared WasmGC property reads"
status: done
sprint: current
created: 2026-12-05
updated: 2026-12-08
completed: 2026-12-08
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
loc-budget-allow:
  - src/index.ts
  - src/compiler.ts
area: compiler
goal: ir-full-coverage
depends_on: [7756]
assignee: "ttraenkler/codex-acorn"
---

# Fuse receiver selection with Prepared WasmGC property reads

## Implementation Plan

Use the Prepared Standalone presentation's sealed native slots and the existing derived receiver-selector unit to identify eligible constant-key read sites. At closed WasmGC finalization, let the existing hinted data lookup inspect the receiver and return hits before selecting a primitive prototype. Put the existing null and undefined diagnostics in an immutable table, addressed only on fallback. Retain the original getter receiver and use the same lookup body. Replace the per-site guard and receiver selection only when the key is already evaluated and the temporary has one consumer.

Keep the optimization in the WasmGC backend and make the compiler invoke one backend finalizer. Reuse the native lookup and the previously shared receiver selector. Use their authenticated function identities, with an instruction and signature check at the closed WasmGC boundary. Continue to emit the generic path for sites with special string properties or incompatible receiver dispatch. The existing semantic fixture should execute the optimized sites and compare the resulting values and errors with V8.

## Result

The isolated patch was built on the Acorn convergence branch at `b57e7d659a06d`. Both control and patched builds matched all 23 native ASTs before and after O4. Both raw builds had zero imports and zero recorded abort bodies. The final backend entry point reproduced the measured raw Wasm byte for byte. The optimized Wasm size declined from 4,587,992 to 4,516,157 bytes (1.6%). The 57 focused tests cover the receiver, nullish diagnostics, virtual string keys, internal GC projection and invocation context.

On Node 25.9.0, each order used 16 warmups and 36 paired Acorn 8.16.0 self-parses with the existing embedded input. Median paired thread CPU time fell by 2.4% and 1.9%. Median paired wall time fell by 1.5% and 0.3%. The 95% bootstrap interval for reverse wall time includes zero. V8 parsed the same source with the same options in 7.6 ms median in both orders. The patched IR medians were 233.5 and 225.1 ms. The two compiler builds took 138.1 and 141.5 seconds while validation jobs overlapped. Those build times are recorded as context for the tested artifacts.

## Profile-guided own-data read inlining

The Prepared standalone WasmGC compiler can train and specialize literal field reads. Compile with `propertyReadProfiling: { mode: "instrument" }`, instantiate the module, initialize it, and exercise a representative workload. Pass the resulting instance to `collectPropertyReadProfile(instance)` from the package entry point. The returned object is JSON-serializable. Recompile the same sources and options with `propertyReadProfiling: { mode: "use", profile }`. The SHA-256 of the uninstrumented compiler output binds the profile to its module.

The compiler selects at most 64 sites with at least 16 observed reads and a live own-data hit rate of at least 98%. It ranks eligible sites by successful reads. Each selected site copies the pure own-data probe from the module's actual property reader. The normal read handles misses with the original receiver and diagnostics. The training module exports its counters. The specialized module preserves the baseline export list. Omitting the option preserves the default binary. This option applies to the Prepared standalone WasmGC route. The compiler barrel exposes the option and collector; the finalization driver supplies the baseline binary fingerprint.

On integration commit `257e3d7d842d`, the Acorn 8.16.0 self-parse trained 3,582 literal sites. The selected 64 sites accounted for 1,953,942 reads, including 1,953,932 own-data hits. Six fresh Node 25.9.0 processes, alternating order with 18 warmups and 18 paired blocks each, measured 1.48% less warm wall time (95% paired bootstrap 0.90–2.14% less) and 1.63% less thread CPU (0.72–2.42% less). This measures the training workload; workload drift can change that result. The O4 module grew from 2,867,011 to 2,874,522 bytes. Both raw and O4 matched the 23 reference ASTs.
