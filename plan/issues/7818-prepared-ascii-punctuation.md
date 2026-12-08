---
id: 7818
title: "Guard single-unit token completions in Prepared WasmGC"
status: done
created: 2026-12-05
updated: 2026-12-08
completed: 2026-12-08
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
goal: ir-full-coverage
related: [7352, 7805, 7811]
sprint: current
---

# Guard single-unit token completions in Prepared WasmGC

The source-derived operator experiment covered 22,994 tokens in the original Acorn self-parse. 14,449 of those required no lookahead. Measure the effect of fusing the shared punctuation terminal with the already guarded tokenizer suffix before adding lookahead or other terminal shapes.

## Implementation Plan

- Derive eligible numeric switch labels, the writable receiver cursor, the actual completion method, and the original token-namespace binding from the existing ASCII transition plan in `src/ir/analysis/ascii-prefix-loop.ts`. Preserve the exact source arm for all ambiguous bindings or semantics.
- Reuse the standalone WasmGC cursor guard in `src/runtime/wasmgc/values/advance-ascii-prefix-body.ts` to authenticate the selected dispatcher through its source identity and increment the live own data cursor. Pass the selection to lowering only after the numeric commit. A miss continues the existing ASCII route without repeating the preceding source effects.
- In `src/ir/ascii-prefix-lowering.ts` emit one terminal lookup and one call for the source arms. Load the live namespace binding through normal lowering and read the selected token property only after resolving the live method, preserving accessors and exceptions. Reuse the ordinary function-object call bridge.
- Prove hits, shadow and accessor misses, exact real ASTs and tokens, historical direct and hosted byte compatibility, and performance against the existing compiler at PR 7871. Keep the existing fallback and stand-alone capability restrictions.

The existing dense numeric switch work and the archived #4157 prototypes remain separate. This slice uses the authenticated ASCII transition and a shared source completion. It does not change general switch lowering.
## Verification

- The final ordinary Prepared Standalone WasmGC build parsed unchanged, resident Acorn 8.16.0 in 49.11 / 49.85 ms. Its immediate base from PR 7871 took 50.48 / 50.61 ms. The same Acorn on native V8 took 3.24 / 3.22 ms. Across two orders of 120 paired blocks, elapsed time dropped 2.60% and 2.04%. CPU time dropped 2.29% and 1.95%.
- The corresponding Deno script changes were 1.66% and 1.15% faster, with candidate medians of 8.23 / 8.23 ms. The O4 control from PR 7871 and the candidate used the same driver, Node 25.9.0, and the same Binaryen pass set. O4 output increased by 565 bytes.
- Raw and O4 matched 23 exact real ASTs and the Deno AST. The O4 module matched all 41,890 Acorn and 5,174 Deno token labels and spans, including EOF. The separate raw witness counted 14,449 Acorn and 2,485 Deno exits, with zero when the exit was disabled.
- Five focused tests cover source admission, shadowing, mutable state, getter order, named reads on primitive namespaces, exact typed access intent and a real hit through a validation-only trap. The independent source review found two problems with synthetic member reads. Preserving the original property access and normal lowering addresses both. Source re-review found no remaining blocker.
- All 54 historical hosted and direct artifact comparisons were byte-identical.
