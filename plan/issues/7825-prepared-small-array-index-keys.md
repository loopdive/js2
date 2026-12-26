---
id: 7825
title: "Reuse hashed string keys for small Prepared Array indices"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-05
updated: 2026-12-25
priority: medium
horizon: s
feasibility: high
reasoning_effort: medium
task_type: performance
goal: performance
parent: 7682
assignee: "ttraenkler/codex"
---

# Reuse hashed string keys for small Prepared Array indices

The Prepared native Array formatter allocates a UTF-16 buffer and a string for every index. A generated-Wasm counter on the local #7877 and #7841 combination found 66,579 of 68,139 calls below 16 in Acorn 8.16.0's warm self-parse. Deno core gave 9,448 of 9,898. Repeated counted parses agreed.

## Implementation Plan

- Reserve a small, immutable key array only with the native Array index formatter. Reuse the canonical WTF-16 string literal initializer, including its existing hash. Register the cache with the native realm's reservation inventory.
- Let the existing formatter answer indices below 16 from that array. Keep the existing unsigned formatter for all other indices and existing callers that have no Array key pool.
- Exercise the boundary in the original Prepared own-name result and verify through the existing array and RegExp suites. Check native WasmGC output, identical historical artifacts and code-size gates.

## Acorn measurement on the composed compiler

With unchanged Acorn 8.16.0, required Prepared Standalone WasmGC, Binaryen O4 and Node 25.9.0, each order ran 120 rotating paired blocks with resident input. The final candidate took 46.75 and 46.08 ms. The two executions of the original control artifact took 47.63/47.85 ms and 47.35/47.42 ms. Native V8 took 3.32/3.30 ms. Paired elapsed reductions against the primary control were 2.53%/3.95%, and against its byte-identical duplicate 1.44%/3.39%. Deno core elapsed time improved 0.87%/2.49% and 1.72%/2.21%, respectively. The optimized module grew by 473 bytes.

Raw and O4 matched 23 reference ASTs and Deno core. O4 matched all 41,890 Acorn and 5,174 Deno token labels and spans. All 30 focused Array tests passed, including a dedicated tail-read witness on both sides of the cache boundary. The independent main port retains its demand-gated reservation of the formatter.

## Verification on the independent main port

- 63 focused Array, own-property-name and RegExp checks passed. The own-name test covers indices 14–18 and redefines index 15 on a separate array.
- The emitted required Prepared own-name fixture keeps its result and uses the unsigned cache branch in the native Array formatter. A fixture with no Arrays and a fixture with an Array but no index-key formatter produced exact baseline bytes. All 51 historical hosted/direct artifact pairs matched.
- TypeScript, source-size and function-size budgets, coercion-site and checker-use ratchets, preservation witnesses, and import-cycle checks passed. The separate runtime-retirement audit reports the same two unresolved dynamic imports on pristine main and on this change.
- Independent source review approved the final patch. The pool holds non-null native strings and uses the existing raw WTF-16 initializer.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `abfdebb3af` (2026-12-05).
