---
id: 7673
title: "Prepared IR path: compile() throws on harness/decimalToHexString.js (charAt delegation produced no value)"
status: done
completed: 2026-11-29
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

## Result (2026-11-29)
**Fix.** `src/ir/from-ast.ts:lowerElementAccess`: the string arm no longer throws when `lowerStringMethodCall("charAt", …)` answers `null`; it falls through to the element read's typed refusal. One line of comment in, the `throw` and its comment out: `from-ast.ts` 17044 → 17043 lines.

**What a program gets now.** The function that holds the read refuses with `element access on string with index … not in slice 12`; under abort bodies (the test262 runner's mode) it compiles to a run-time abort, so `decimalToHexString(65)` aborts when called and every other function answers. The harness file is not *answered* yet: that needs string methods on the Prepared lane (a `charAt` plan for its resolver), which is a feature of its own.

**Siblings.** `lowerStringMethodCall` has three callers:
- the element read (this fix);
- the method call `s.<m>(…)`: already declines a `null` plan with a typed refusal (`method call .charAt(...) on string not in slice 4`), for `charAt`, `charCodeAt`, `substring`, `slice`, `indexOf` alike — probed, no throw;
- the `String.prototype.<m>.call(…)` / `new String(v).<m>(…)` borrow, which raises an invariant on `null`: not reachable on the Prepared lane, whose `isAmbientStringBinding` answers yes only for the callee of a direct `String(v)` call, never for the root of a borrow — probed (`charAt`, `charCodeAt`, `indexOf`, `substring` borrows compile and abort at run time).
No other string use reaches a plain `throw`: `s == null`, `s.foo`, `s.charAt` as a value, `s[i]` with an unproven, negative, fractional or string index, a `while` loop index, a nested function's read of the outer literal.

**Probes against node (fresh realm, each agreement with a wrong twin), 42 programs.** Main's sources: 7 of the first 22 throw out of `compile()`. This branch: 5 right, 34 aborted, 3 refused by a TypeScript diagnostic, 0 wrong, 0 thrown.

**test262 files that include `decimalToHexString.js`.** 82 files of `test262/test` name it; which 2 the ES5 measurement counted was not established. A sample of 17 (every 5th, plus `test/harness/decimalToHexString.js`): main's sources throw out of `compile()` for all 17; this branch 0 throw — 16 refuse for another reason (`decodeURI` / `decodeURIComponent` / `encodeURIComponent` have no call plan, an array literal has no vec), 1 aborts at run time.

**Bytes.** 9 Prepared programs that compile (the `assert.js` + `sta.js` prelude twice among them) and 6 ordinary programs × gc / standalone, two of them the proven string element read itself (`hex[n & 0xf]`, a counted loop's `s[i]`): sha256 identical to main's sources.

**Tests.** `tests/issue-7673-decimal-to-hex-harness.test.ts`: 2 node agreements with wrong twins, 5 run-time aborts, 1 refusal; 93 s. `tests/issue-2972.test.ts` (the ordinary pipeline's test of this delegation) fails 5 of 9 rows on main's sources and the same 5 here.
