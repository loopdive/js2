---
id: 10115
title: "Stop at an unconditional exit before unobserved lexical declarations"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
reasoning_effort: high
feasibility: easy
task_type: bug
area: ir
goal: npm-library-support
horizon: s
sprint: current
related: [7590, 8206, 8477, 8952, 10107]
---

# Unobserved lexical bindings after an exit

The prepared compiler rejects `function f() { return 7; let x; }` with
`unexpected statement before tail (got ReturnStatement in f)`. TypeScript
5.9.3 contains this pattern in `withContext` at line 162904 of
`lib/typescript.js`. The return precedes local function declarations and
an unreachable `let ExpressionType;` at line 163240. The function bindings
are already established at entry. The lexical name occurs only in a later
unreachable expression. Both ef1956a9 and the candidate for #10107 reached
the same refusal with the complete dynamic npm workload and 4000 KiB stack.

## Implementation Plan

- Keep the existing statement-list exit scan in
  `src/ir/functions/function-hoisting.ts`. Reuse the lexical entry analysis
  to recognize simple function-body declarations whose binding is never
  observed before the declaration. Require a resolved symbol and exclude
  dynamic scope, nested lists, resources and patterns. Preserve all var
  binding checks and the ordinary handling of hoisted functions.
- Compare the prepared result with Node for an exit before declarations
  and an unreachable initializer. Check the original refusal where the
  binding matters, including captured reads, shadowing and direct eval.
- Run the full TypeScript dynamic worker with the original options and
  report the next outcome separately from a successful workload timing.

## Verification

The prepared lowering now uses the existing entry-cell decision for the
same block as the declaration. There is no second reachability walk or new
return emitter. The dynamic-scope check is shared by the candidate names in
one list. No other statement-list consumer changes.

On bb94d9d0 the reduced nested function failed before the change with
`ReturnStatement` on both backends. Both now agree with Node, including
the early throw and the count of side effects. Six counterexamples keep
the refusal for a lexical read, write, capture, shadowing or direct eval.
Vitest passed 20/20 across #10115, #7590 and #8206. Prettier passed on
the implementation and tests.

On Node 25.9.0 with 12288 MiB old space, 4000 KiB stack and one Binaryen
core, the full `typescript` standalone-dynamic perf worker reached a
nonempty binary in the 2700 s budget. A diagnostic hook only observed the
old rejection site. It did not fire. After 729.98 s of compilation the
benchmark rejected four unsupported function bodies before optimization.
The three displayed examples concern a computed CommonJS require,
`__filename` and `__dirname`. The lane remains a compile error. There is
no runtime result.

Test262-Editions: default
