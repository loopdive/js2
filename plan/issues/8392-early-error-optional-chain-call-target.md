---
id: 8392
title: "Early errors: an optional-chain call as an assignment target (`a?.b() = v`) is not reported"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: high
task_type: bug
area: compiler
language_feature: assignment
goal: correctness
sprint: Backlog
related: [8346, 7394]
assignee: "ttraenkler/claude-es5"
---

# An optional-chain call target is not an early error

`a?.b() = v`, `a?.b()++`, `for (a?.b() in o)` are OptionalExpressions: their
AssignmentTargetType is invalid in every mode (never web-compat), so each is a
SyntaxError (node: "Invalid left-hand side in assignment" / "... in for-loop").

`hasOptionalChain` (`src/compiler/early-errors/predicates.ts`) recurses through
a PropertyAccessExpression and an ElementAccessExpression but not through a
CallExpression's callee, so it answers `false` for `a?.b()` (the `?.` sits on
the callee; the call's own `questionDotToken` is undefined), and the assignment,
update and for-in/of checks (`node-checks.ts`, `assignment.ts`) report nothing.
`a?.() = v` is reported (the call carries the token).

Found by the fresh-context review of PR #8410 (#8346), probes p58
`a?.b() = g()` and p61 `for (a?.b() in [1])`: node SyntaxError; Prepared head
NO-EMISSION with an unrelated refusal (`optional/spread function-object member
call is unsupported`), no FRONTEND(early) phase. The IR side is closed in #8346
(`webCompatCallTarget` tests `ts.isOptionalChain(call)`, which TS sets on every
link of a chain, the final call included), so the lowering refuses these targets;
this issue is the missing early error.

## Implementation Plan

- `hasOptionalChain`: recurse through `ts.isCallExpression(expr) ? expr.expression`
  as it does for the two access kinds, or replace the hand-written walk by
  `ts.isOptionalChain(expr)` on the stripped expression plus the parenthesised
  case the walk handles today (`(a?.b)() = v` is a plain CallExpression and must
  stay web-compat in sloppy code).
- Tests: `a?.b() = 1`, `a?.b()++`, `++a?.b()`, `for (a?.b() in o)`,
  `for (a?.b() of o)` each report the existing optional-chain message;
  `(a?.b)() = 1` stays unreported in sloppy code.
- Acceptance: the five shapes are early errors on every path that runs the pass;
  no change to the IR lowering.
