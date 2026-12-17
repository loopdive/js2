---
id: 8099
title: "Fold signed i31 literals at the native Prepared Number boundary"
status: done
completed: 2026-12-17
created: 2026-12-17
updated: 2026-12-17
priority: high
horizon: s
feasibility: easy
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [8069]
assignee: "ttraenkler/codex"
---

# Fold signed i31 literals at the native Prepared Number boundary

## Evidence

On 17 December 2026 the experimental Acorn self-parse called the Number boxer
278,711 times. The most frequent site fed a constant positive zero to a fresh
record initializer 32,468 times. Folding the signed i31 branch in the experiment
saved 14,165 optimized module bytes. The paired warm timing was inconclusive.
Repeat on main independently of the experimental passes.

## Implementation Plan

1. Pass the native Number boxer identity from `native-realm.ts` through
   `number-projection.ts`. Check the closed Wasm signature and resolve
   physical function handles with the existing matcher.
2. In `number-regions.ts`, reuse the current traversal to fold adjacent
   `f64.const` and native boxing calls only for exact signed 31-bit integers
   other than negative zero. Preserve all other values and unrelated calls.
3. Test the actual emitted instruction sequence, boundary values, signed zero,
   NaN and infinities, and rejection of an unknown boxer. Compare full Acorn
   output and module bytes with the same main source, keeping V8 and direct
   Wasm as timing controls. Check host bytes and affected Test262 results.

## Quality acceptance

Use the existing traversal, native signature table and function-handle matcher.
Keep the JS host unchanged. Add no new traversal, budget exemption or runtime
dependency. Evaluate code size separately from warm execution time.

## Results

Measured on 17 December 2026 against main `b27c8a29` on ARM64, Node 25.9.0.
Acorn 8.16.0 parsed its own unmodified ECMAScript 2025 module. The standalone
Prepared build had no imports or abort bodies. The O4 module shrank from
2,729,237 to 2,714,655 bytes. A separately instrumented copy counted 140,463
calls to the Number boxer per parse, down from 278,711. There was no reduction
in struct allocations. The native boxer already represents these integers as
immediates.

| Build | Compiler (s) | O4 (s) | Harness (ms) | Read (ms) | Load/compile (ms) | Init (ms) | Cold (ms) | Warm (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| main | 30.10 | 24.09 | 31.53 | 1.42 | 9.56 | 17.09 | 100.63 | 21.10 |
| Folded | 30.05 | 23.75 | 31.51 | 3.21 | 9.59 | 17.07 | 101.76 | 21.07 |
| Direct Wasm | — | — | 31.51 | 5.16 | 7.15 | 25.52 | 259.54 | 70.06 |
| Native V8 | — | — | 31.91 | 1.10 | 2.25 | 0.06 | 16.96 | 3.95 |

Compiler and optimizer timings are single observations. Eight groups with
rotating order gave a paired warm change of −0.65% (95% bootstrap interval
−1.20% to +1.51%). A duplicate main measured 21.12 ms. This is a code size
improvement. No reliable speed or memory improvement was measured.


## Verification

The standalone integration test checks the emitted i31 endpoints and 60 runtime
cases. All six focused tests and the TypeScript, lint and budget checks passed.
Raw and O4 matched 23 ASTs, both API cases and both streams of 41,890 tokens.
The 26 JS-host checks, including 11 refusals, matched byte for byte.

Two disjoint Test262 manifests were compared file by file with main. The 320
cross-edition cases retained 102 passes, 42 failures and 176 compilation errors.
The 535 numeric cases retained 399 passes, 46 failures and 90 compilation errors.
There were no changes in verdict, diagnostic, strictness, abort bodies, path
verification, execution path or whether the test was reached. The two samples
do not establish full-edition coverage.
