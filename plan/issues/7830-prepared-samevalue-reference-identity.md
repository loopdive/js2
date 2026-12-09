---
id: 7830
title: "Short-circuit native Prepared SameValue on identical references"
status: done
created: 2026-12-05
updated: 2026-12-05
completed: 2026-12-05
priority: medium
feasibility: high
reasoning_effort: medium
horizon: s
sprint: current
goal: acorn-dogfood
---

# Short-circuit native Prepared SameValue on identical references

## Problem

The native Prepared SameValue provider performs its complete primitive dispatch before consulting reference identity. Many of its Acorn calls compare an identical WasmGC reference. A prior [Wasm experiment](https://github.com/loopdive/js2/pull/7526#issuecomment-7446571916) isolated this path from changes to strict equality.

## Implementation Plan

Prepend one positive identity guard in `src/backend/wasmgc/resources/native-object-same-value.ts`. Check the WasmGC `eq` types before casting, use the existing scratch locals, and return true only when `ref.eq` succeeds. The existing shared SameValue emitter handles every miss. SameValue is reflexive for identical carriers, including a boxed NaN. Positive and negative zero retain distinct carriers.

Keep the provider signature and shared emitter unchanged. The early guard belongs to the native SameValue provider. The strict comparison and historical codepaths continue to use their existing dispatch. Preserve the historical NaN source replay and compare the raw compiled bodies to confirm that only the native provider changed.

## Verification

Regression test: `tests/issue-3518-native-object-descriptor-resources.test.ts` (native SameValue identity guard and descriptor fixtures).

A separate instrumented copy of the compiler output observed 322,993 early returns in 334,827 SameValue calls on unchanged Acorn 8.16.0 and 40,805 in 62,258 calls on the Deno core script. The source-built control and candidate differed in one raw Wasm function, `__object_is`. The raw module grew by 35 bytes and the O4 module by 31 bytes. Both builds used the required Prepared Standalone WasmGC pipeline. Candidate raw and O4 matched 23 reference ASTs and the Deno AST. Candidate O4 matched all 41,890 Acorn and 5,174 Deno token labels and spans.

Warm elapsed time used resident input, stock Node 25.9.0, and 120 paired blocks per order. Paired savings use a byte-identical duplicate of the control.

| Workload | Order | Control duplicate | Candidate | Native V8 | Paired savings with 95% interval |
| --- | --- | ---: | ---: | ---: | ---: |
| Acorn self-parse | Forward | 44.42 ms | 42.75 ms | 3.23 ms | 3.93% [3.60%, 4.21%] |
| Acorn self-parse | Reverse | 44.25 ms | 42.93 ms | 3.21 ms | 2.81% [2.50%, 3.06%] |
| Deno core | Forward | 7.32 ms | 7.26 ms | 0.54 ms | 0.99% [0.59%, 1.30%] |
| Deno core | Reverse | 7.37 ms | 7.29 ms | 0.55 ms | 1.06% [0.49%, 1.60%] |

These full-parser results apply to the existing Acorn integration. The independent main port covers the native SameValue and descriptor fixtures, the historical NaN replay, and the Prepared strict-equality fixtures. The public main control still stops during strict Prepared Acorn admission at existing RegExp-protocol, BigInt, and driver TDZ cases.

Fresh source review verified the guard and untouched historical emitter. The cold dispatch retains its terminal identity test, which preserves the shared emitter and its exact historical replay.
