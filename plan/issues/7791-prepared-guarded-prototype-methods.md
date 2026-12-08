---
id: 7791
title: Guard direct calls to statically identified prototype methods
status: done
sprint: current
created: 2026-12-04
updated: 2026-12-08
completed: 2026-12-08
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: ir-full-coverage
related: [7354, 7772]
loc-budget-allow:
  - src/ir/core/nodes.ts
  - src/ir/builder.ts
  - src/ir/from-ast.ts
# 2026-12-04: The existing source-call and closure-allocation records and their sole builder carry
# an optional method identity hint. Candidate discovery and all Wasm generation live in dedicated modules.
---

# Guard direct calls to statically identified prototype methods

## Implementation Plan

1. Measure the actual lifted targets of dynamic method calls in a warm Acorn self-parse. Compare guarded direct calls with physical body inlining on the same module.
2. Select candidate methods from source prototype assignments and static property calls. Keep the ordinary property access and argument evaluation intact. Authorize the fast path only using the immutable identity of the actual closure produced by the compiler.
3. Reuse the native source callable and dispatcher signatures. Pass the original closure, receiver, arguments and lifted invocation context. Preserve the existing dispatcher for every miss and unsupported ABI.
4. Qualify an actual source build on the 23-case exact AST oracle, a receiver and mutation witness, two separately instantiated baseline controls and the existing output compatibility corpus.

## Evidence

In the original three-process CPU profile, 3,903 of 50,098 samples were directly in the method dispatchers. A self-parse performed 1,055,461 dynamic dispatches, including 106,410 calls to the parser’s token-consumption helper. A diagnostic rewrite of 168 statically named call sites observed 613,269 guarded direct calls. Against the original #7804 Wasm module and its independent byte-identical duplicate, each four-process wall-time comparison measured a 2.30% reduction. The original property lookup and alternative-call path remained live. Additional inlining of the two small function bodies increased code size by 4,295 bytes and had an inconclusive wall-time effect.

## Tests

- `tests/issue-7791-guarded-prototype-method.test.ts`
- `tests/prepared-invocation-context.test.ts`
- `tests/dogfood/acorn-prepared-standalone-corpus.mjs`

## Compiler build on 6fc89bd611e3

Acorn 8.16.0 parsed its own 230,975-byte source. The compiler selected 303 method and actual-arity combinations from source. Three instrumented self-parses each took 956,784 guarded calls across 205 combinations. All selected calls in this input hit the private code identity. The overwritten and borrowed method fixtures exercise the miss path. Each independent Node 25.9.0 process instantiated both versions, a second copy of the exact baseline bytes, and the earlier diagnostic prototype. Four processes per series provided 80 paired blocks and 160 measured warm parses for each version. Intervals below are 95% block-bootstrap intervals resampled by process.

| Series | Wall vs baseline | Wall vs duplicate baseline | Thread CPU vs baseline | Thread CPU vs duplicate baseline |
| --- | --- | --- | --- | --- |
| First | −6.10% [−11.05, −2.39] | −6.36% [−10.98, +0.24] | −4.36% [−8.69, −0.90] | −3.06% [−6.00, −1.24] |
| Repeat | −3.54% [−6.19, −0.97] | −3.89% [−5.53, −1.85] | −4.08% [−6.10, −1.42] | −3.59% [−5.43, −0.37] |

The original raw and O4 modules contain 4,670,886 and 4,586,626 bytes. The guarded builds contain 4,697,354 and 4,606,898 bytes, an increase of 20,272 bytes after O4 (+0.44%). The baseline O4 SHA-256 starts with `74eda9632bed`. The candidate starts with `7b9bc436bffd`. Both raw and O4 passed all 23 exact AST comparisons. All 42 existing JS-host/default, forced JS-host/direct and Standalone/direct compatibility pairs matched byte for byte.

## Combined build on f53e50d65690

Five fresh Node 25.9.0 processes each instantiated the field baseline, a byte-identical duplicate, guarded methods on 6fc89bd611e3, the original 6fc89bd611e3 baseline, and the combined source build. Each process contributed 20 paired blocks and 40 measured warm self-parses per version. The 95% intervals resample processes and paired blocks.

| Combined compared with | Warm wall time | Warm thread CPU |
| --- | --- | --- |
| Published field baseline | −3.33% [−4.06%, −2.70%] | −3.27% [−4.17%, −2.77%] |
| Duplicate field baseline | −3.40% [−4.39%, −2.61%] | −3.78% [−4.33%, −3.13%] |
| Original 6fc89bd611e3 | −8.03% [−9.36%, −7.07%] | −8.34% [−9.42%, −6.94%] |
| Guarded methods alone | −4.77% [−28.21%, −2.79%] | −4.51% [−28.15%, −3.18%] |

The field baseline and combined parser contain 4,671,368 and 4,697,836 raw bytes. Their O4 modules contain 4,586,853 and 4,607,125 bytes (+20,272 bytes, +0.44%). The respective O4 SHA-256 values begin with `6ea786b70337` and `540d34131549`. The combined raw and O4 modules both passed 23/23 exact AST comparisons. All 42 compatibility pairs were byte-identical, and all 38 recent ES5 Test262 gains executed successfully on both versions. Both O4 builds used the project's standard Binaryen settings, which omit the unsupported flatten pass for standardized try_table output.
