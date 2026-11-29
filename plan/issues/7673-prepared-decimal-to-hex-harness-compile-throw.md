---
id: 7673
title: "Prepared IR path: compile() throws on harness/decimalToHexString.js (charAt delegation produced no value)"
status: in-progress
sprint: current
created: 2026-11-29
updated: 2026-11-29
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
goal: ir-full-coverage
depends_on: []
related: [7354]
---

# #7673 — compile exception on `harness/decimalToHexString.js`

## Problem
Compiling any test that includes test262's `harness/decimalToHexString.js` on the Prepared path throws out of `compile()`:
`IrProgramDriverInvariantError: charAt delegation produced no value`. Hard rule: never an exception out of `compile()` — refuse instead. 2 ES5 files include this harness file. Found by the ES5 measurement of 2026-11-29 (main 4726d385).

## Acceptance
- No exception out of `compile()` for this harness file: it compiles and answers as node, or refuses with a reason.
- Find why the `charAt` delegation can produce no value (which receiver / argument shape) and fix the cause, not the symptom; if the shape cannot be lowered yet, the selector must refuse it before the driver runs.

## Implementation Plan
**Shape.** A string element read whose index is proven in bounds — `hex[n & 0xf]`, `hex[3]`, or `s[i]` under a counted loop — on a receiver from-ast types `string` (a never-reassigned local bound to a string literal, inside a function). The harness has it twice: `hex[n & 0xf]` in `decimalToHexString` and in `decimalToPercentHexString`.

**Cause.** `src/ir/from-ast.ts:lowerElementAccess` lowers that read through `lowerStringMethodCall("charAt", …)`, which answers `null` when the lane has no plan for the method (`cx.resolver?.stringMethodPlan`). The ordinary pipeline's resolver always plans `charAt`, so the arm treated `null` as impossible and threw a plain `Error`. The Prepared program's resolver (`program-source-units.ts`) plans no string method, so every such read threw out of `compile()`.

**Fix, in the arm that owns the rule.** A `null` from the delegation is "this lane does not lower the read", the answer the call `s.charAt(i)` already gives for the same `null` a few hundred lines down: fall through to the element read's typed refusal (`IrUnsupportedError`, "element access on string … not in slice 12"). The Prepared path has no selection stage of its own (`unselected: true`): a typed refusal raised in from-ast *is* its refusal, and under abort bodies it becomes the function's run-time abort.

**Structure.** One arm in `lowerElementAccess` loses its `throw`; nothing is added. `from-ast.ts` shrinks. No new file, no new predicate.

**Siblings to check.** The other callers of `lowerStringMethodCall` and every other string method with the same receiver shape (`charCodeAt`, `substring`, `slice`, `indexOf`, …), as calls and as `String.prototype.<m>.call(…)` borrows.

**Quality criterion.** The two callers that can see a `null` plan (the element read and the method call) decline the same way; no lane test, no Prepared-only branch in from-ast.

**Correctness criteria.** No exception out of `compile()` for any probe around the shape; a function that holds the read aborts when called and leaves the rest of the program answering as node; the ordinary pipeline's bytes are unchanged.
