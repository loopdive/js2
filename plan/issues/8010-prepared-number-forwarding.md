---
id: 8010
title: "Forward native numbers through Prepared carrier round trips"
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
related: [7683, 7991, 8009]
assignee: "ttraenkler/codex"
---

# Forward native numbers through Prepared carrier round trips

## Evidence

On 15 December 2026 the full standalone Prepared self-parse of Acorn 8.16.0 on [the direct receiver branch](https://github.com/loopdive/js2/pull/8085) entered the numeric unboxer 503,272 times per parse, both raw and O4. The raw local provenance probe found 72,422 with a single static box producer, including 41,967 computed keys in two scope loops. These are candidates. A single physical writer does not by itself prove SSA identity. The separate 64,698 reads of mutable globals are outside this proof. See [the census](https://github.com/loopdive/js2/pull/7526#issuecomment-7749880540).

## Implementation Plan

1. In `src/ir/passes/forward-boxed-numbers.ts` recover the original SSA operand of a native number box when the matching number unbox consumes that exact result. Forward chains without replaying a read or a call. Keep all other carrier users. Unknown carriers, values read back from mutable storage and coercions retain their original semantics. Preserve negative zero, fractions, infinities and NaN.
2. In `src/ir/program-middleend-ir.ts` restrict the rewrite to standalone WasmGC with native number boundaries. Feed the result to existing hygiene so folding, dead code elimination and counter narrowing see the original value. Reuse the deep operand renamer from `src/ir/passes/inline-small.ts` for instruction and terminator uses. Remove the duplicate terminator walk in `src/ir/passes/gvn-core.ts`. Quality criterion is a single proof independent of the consumer, no new runtime mechanism, no dependence on source spelling, no extra allocation or speculative type fact at runtime.
3. In `tests/issue-8010-prepared-number-forwarding.test.ts` exercise nested and transitive uses, retained carriers, dynamic inputs and evaluation order. Check raw and optimized standalone Acorn, ASTs and API, token streams and negative mutations, affected test262 verdicts and byte-identical host output. Compare the full warm parse with matched controls, native V8 and direct Wasm. Report physical work removed, bytes and timings independently.
