---
id: 8011
title: "Keep bitwise results in i32 through integer consumers and truth tests"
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
related: [7683, 7992, 8010]
assignee: "ttraenkler/codex"
---

# Keep bitwise results in i32 through integer consumers and truth tests

## Evidence

On 15 December 2026 [native number forwarding](https://github.com/loopdive/js2/pull/8088) left two OR results per iteration in each of two scope lookups widened to f64 and immediately converted to an integer again. V8 on ARM64 keeps the mask in a register through OR and the flag test. The complete Acorn module has nine direct bitwise-to-bitwise edges in seven functions. A [standalone experiment](https://github.com/loopdive/js2/pull/7526#issuecomment-7751043702) eliminated 83,934 of the conversions in those two loops. Its O4 module was 1,091 bytes smaller. The paired warm timings did not establish a speed change.

## Implementation Plan

1. In `src/ir/passes/narrow-bitwise-results.ts`, identify JS numeric bitwise results whose only consumers require the low 32 bits. Include the exact truth test `abs(integer) > 0` when the magnitude has no other use. Preserve the final Boolean type, operand evaluation and JS conversions. Reject mixed numeric observations, nested exits and terminator escapes. Include unsigned right shift only where signedness is unobservable. Work from checked SSA values without matching source text.
2. Run `narrowBitwiseResults` in `src/ir/program-middleend-ir.ts` before the existing final cleanup for a single native standalone projection. Register the module in `scripts/compiler-boundaries.json`. Bound the consumer index by candidates rather than all program values. No additional cleanup round, runtime guard or helper.
3. Add positive and negative IR tests in `tests/issue-8011-prepared-integer-consumers.test.ts`. Check the emitted raw and optimized binaries against native JavaScript across edge inputs and mixed uses. Require exact AST, API and token agreement, token mutation detection, matched standalone test262 verdicts and byte-identical host output. Compare the full warm parse with matched controls, the old direct Wasm path and native V8. Report compile time, startup, machine code, module size and parse time separately.
