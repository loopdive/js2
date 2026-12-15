---
id: 7999
title: "Guard object identity at strict comparisons of field values"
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
related: [7981, 7983, 7984, 7995, 7996, 7997]
assignee: "ttraenkler/codex"
---

# Preserve object identity from the read to the comparison

## Evidence

On 2026-12-15 a fully Prepared standalone Acorn 8.16.0 self-parse performed 577,197 generic strict comparisons. Two read-to-comparison sequences fed the right operand 284,869 times, either directly on the stack (128,408) or through a saved local (156,461). Both operands in those cases were ordinary objects or subtypes. This was an instrumented replay of the [module-field experiment](https://github.com/ttraenkler/js2/blob/d03592044a068/plan/issues/7997-prepared-field-access.md) on e6a7249495d4. It reproduced raw SHA-256 `5c4b6bc3fd695c91a90a98ba582d1b2b8d2d13ca6f35ed3aa4bd4ab8f857145d` before probing and passed 23 AST and two API controls after probing. Counts measure reach. They do not prove types.

## Implementation Plan

1. On main c44cbb9c4166 use the existing authenticated object representation and strict comparison handle at the closed Prepared projection. In `src/backend/wasmgc/program/fused-property-numbers.ts` reuse the evaluated-operand analysis in `receiver-paths.ts`. Preserve the existing read, its evaluation order, side effects, diagnostics and the specialized builtin comparison. Keep property selection separate from comparison emission. Do not copy the full source-read matcher or use key names.
2. Compare an inline object guard at the consumer with a shared guard. Ordinary object identity is decisive only after a live type proof. Allow eq-compatible references for a direct Wasm reference comparison. Retain the original generic comparison with both saved values on uncertainty, especially for NaN, signed zero, noninterned strings, BigInt, wrapper objects, null and undefined. No getter may run twice. Require no changes to JS-host emission.
3. Exercise real emitted modules with two live shapes, aliases, primitive substitutions, changes in accessors or prototypes, exceptions and reentry. Include a positive direct-hit control and a negative fallback control. Require identical outcomes against Node and a verified boundary inventory. Validate targeted test262 editions and host bytes. Keep CI as the full regression check.
4. Measure the complete unchanged warm self-parse in reordered runs against the same base, a duplicate control, the direct artifact and V8. Compare the composition with shared module fields and assess code size, compiler, module, initialization, harness, cold and warm times individually. Recheck ASTs, tokens and both APIs. Report if a simplified shared mechanism survives without a stand-alone speed claim.
