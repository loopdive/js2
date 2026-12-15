---
id: 8013
title: "Reuse guarded invocation for constructors reached through source bindings"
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
related: [7791, 7988, 8002, 8012]
assignee: "ttraenkler/codex"
---

# Reuse guarded invocation for constructors reached through source bindings

## Evidence

On 15 December 2026 the required standalone Acorn 8.16.0 build at [the allocation-origin change](https://github.com/loopdive/js2/pull/8094) (`80b7f6a88f62`) had 71 `dyn.construct` sites before dynamic legalization. Of these, 61 read ten distinct source globals. Each has a projected source closure stored into that same binding. Seven other sites construct realm intrinsics and three take the current receiver. The instrumented build reproduced the control SHA-256 `3619b1f203dc610235f7770e4bf1759af2f57fc96d0a6aa951b63683bd55cfd6`, 23 exact ASTs and both API cases.

An earlier [experiment](https://github.com/loopdive/js2/pull/7526#issuecomment-7751708962) reached 41,131 of 41,132 dynamic construction calls by selecting a candidate by spelling. Rebinding and shadowing make spelling a poor selection mechanism. Using the compiler's existing binding identity also avoids a new syntax analysis and changes to method owner selection.

## Implementation Plan

1. In `src/ir/program/function-value-projection.ts` connect a projected closure's direct store to its source global and a construction's evaluated callee to the corresponding direct load. Use the same canonical binding key regardless of unit order. A candidate is a prediction. Only the identity test on the evaluated closure can authorize the fast call.
2. Collect associations on the existing use-count walk in `src/ir/program/dynamic-value-legalization.ts`. Preserve method hints. In `src/ir/program/dynamic-function-operations.ts` pass the candidate only to ordinary invocation, leaving construction checks, bound calls, prototype lookup, receiver, argument effects and return replacement in place. Decline the program when it observes `new.target`. Use the existing dispatcher and guarded invocation ABI. [Session C owns independently proved targets](https://github.com/loopdive/js2/pull/7526#issuecomment-7752035958).
3. In `tests/issue-8013-prepared-construct-bindings.test.ts` check activation, mutation and miss behavior on compiled standalone code. Compare the parent and candidate on unchanged Acorn, using raw and O4 AST and public API receipts, token and mutation comparisons, direct-call counters, compact storage, allocated and retained heap, and a paired full warm parse with a duplicate control, historical direct Wasm and native V8. Check host bytes, affected test262 verdicts and refusal behavior separately.
