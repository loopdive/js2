---
id: 7960
title: "Carry a numeric property value directly to f64 on Prepared Standalone"
status: done
sprint: current
created: 2026-12-12
updated: 2026-12-12
completed: 2026-12-12
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: ir-full-coverage
related: [3673, 7756]
---

# Carry a numeric property value directly to f64

Acorn reads a value once and then converts it to a number for arithmetic or comparison. On compiler a3c6cf1a, instrumenting a full self-parse of Acorn 8.16.0's 230,975 source bytes attributed 324,243 conversions to property reads. All carried an i31. The most frequent identifiable consumer was an ECMAScript version comparison, with 82,158 executions of f64.ge.

## Implementation Plan

Use the completed native realm's predicate and unboxing reservations at the closed WasmGC boundary. Recognize the primitive-kind disjunction and the extraction of the same saved value in its numeric arm. Require that the saved value traces back to a property read. Decode an i31 directly or read an existing Number cell's f64 payload. Run the existing conversion for other representations. Preserve the receiver, accessors, observable coercions, exceptions, and the original stores.

Check exact ASTs for all 23 inputs before and after O4. Count actual accesses and conversion helpers on identical inputs. Compare warmed parse wall time and thread CPU in six independent interleaved process groups with swapped ordering, a duplicate control, and native V8. Report module bytes separately. Exercise alternative representations and coercion side effects, and check JS-host bytes.

## Main validation, 2026-12-12

Both builds used 9fc113ab1de0a2f478cbeaac4a139741d514a7b3, Acorn 8.16.0 and the unmodified ECMAScript 2025 module self-parse. All 23 complete reference ASTs matched on raw and Binaryen O4 output, with zero abort bodies and zero host imports. Recompiling the final source reproduced the candidate raw binary byte for byte.

| O4 artifact | Bytes | SHA-256 |
| --- | ---: | --- |
| Main | 2,849,301 | 037383793154e4af60de959c7a6938d0d87456b67731052ce31ac808a7034f9b |
| Numeric property consumer | 2,863,617 | 679c0bb38b9becb58eb52a8636bc180129797b63c0dab5bcc828c3ac14519add |

The specialization adds 14,316 bytes (0.50%). On one separately instrumented complete parse, it eliminated 324,243 calls each to the Number/Boolean/String/undefined tests and the primitive unboxer before O4. Both builds performed 3,578,173 fast Gets, 227,485 generic Gets, 2,189,087 own-property searches and 345,424 box operations. The canonical property and table store counts also matched.

Both compilers passed the same 16 semantic cases, including fractional and large numbers, NaN, negative zero, a throwing getter, accessor counts and observable valueOf/toString ordering. All 29 tests in the three affected backend suites passed. The dynamic fixture's JS-host binary was byte-identical. Both compiled 16 of 17 upstream unary-plus tests to a passing verdict in the local original-harness run. The same remaining row (S9.3_A1_T2.js) required a QuickJS eval provider unavailable at its pinned build key.

The first six fresh process groups included two identical Main controls, candidate, direct Standalone and V8. The machine was concurrently building and running tests during this series. The median of within-group warm wall medians was 78.81 ms for Main, 78.95 ms for the candidate, 133.06 ms for direct and 7.42 ms for V8. Corresponding thread CPU medians were 72.80, 70.04, 116.86 and 6.94 ms. Pairing by block produced a candidate CPU reduction of 3.01% (95% interval −0.23 to 4.77) and 2.48% (0.47 to 4.83) against duplicate controls. Both wall-time intervals included zero. Direct counted all 422 statements, but failed the driver's full AST comparison on all 23 cases. V8 parsed the same source and options natively.

After the other builds finished, a second series used a prespecified ten A/A/B process groups, with 22 warmups and 26 interleaved two-sample blocks per group. The candidate reduced both wall and thread CPU in all ten groups against both controls. Main measured 47.82 ms wall and 47.26 ms CPU, candidate 46.58 and 45.92 ms, and the duplicate 47.81 and 47.28 ms. The paired wall-time reductions were 3.25% (95% interval 2.30–3.75) and 3.06% (1.95–3.65). The CPU reductions were 3.22% (2.36–3.73) and 3.15% (2.00–3.51). Both A/A intervals included zero. This second series timed only Wasm A/A/B. The separate five-lane series above provides the V8 reference.

On the updated public main 90e6d1ed09b28f2ceff05d0cd4d6f6a9e8f191bc, both freshly compiled raw modules were byte-identical to their respective measured inputs and both again passed 23/23 ASTs.
