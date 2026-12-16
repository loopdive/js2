---
id: 7929
title: "arguments as an object in function expressions whose formals are unused (Prepared path)"
status: done
created: 2026-12-08
updated: 2026-12-08
completed: 2026-12-08
priority: medium
horizon: s
feasibility: medium
sprint: current
goal: ir-full-coverage
parent: 7350
related: [7562, 7717, 7927]
---

# arguments as an object in function expressions whose formals are unused

## Problem

The Prepared path builds a function's own arguments object as a value (`js.object.create-arguments`, f4a20c1c)
only for a function expression without formals. With formals, any use of `arguments` other than `.length` or
`arguments[i]` is the refusal "arguments object beyond arguments.length", because a sloppy function's object is
mapped onto its formals (§10.4.4). The ES5 Prepared census of 2026-12-08 (main 5f97e0aa, local, standalone, honest
oracle, 5,019 of 9,029 files reached) has 55 files at that refusal, 49 of them in function expressions
(`built-ins/Object/defineProperty`, `defineProperties`): `var func = function (a, b, c) { return arguments; }`,
`(function (a, b) { Object.defineProperty(arguments, …) })(…)`.

## Implementation Plan

- `analysis/ast-scope.ts`, `materializesStableArguments`: also admits plain identifier formals (no default, rest or
  pattern) that the body, nested functions included, never names (`namesOwnFormal`, scope-correct through
  `bindingScope`), declares none as a top-level function (sloppy §10.2.11 step 36 writes the formal) and has no
  direct `eval` (which can name any). The parameter map then aliases nothing observable, so the ordinary object
  equals the mapped one. Any other body keeps today's refusal. As for an indexed frame, a specialised formal (not the
  dynamic carrier) is refused (`requireDynamicIncoming`, shared with `functionArgumentsFrame`).
- `arguments-object.ts`, `closureArgumentsObject`: the object's argument vector is the first `count` formals'
  incoming values followed by the extras (`entryVector`): the extras are taken first, then the entry count (the frame
  keeps it, so the caller no longer reads it a second time), then `js.closure.vector:N` and the existing splice
  `js.closure.arguments`.
- `js.closure.vector:N` (#7927) gains a leading length operand: it packs the first `length` of its N operands. A
  bound [[Construct]] passes N. The fixed-array step is shared with `publish-extras:N` (`fixedArray`).

Quality criterion: no second arguments-object builder and no second vector builder.

## Acceptance

- `tests/prepared-arguments-unused-formals.test.ts`: fewer, equal and more arguments than formals; descriptors,
  callee (sloppy value, strict accessor), the brand; a descriptor field and an apply list (Node agreement).
- `tests/issue-7562-prepared-arguments.test.ts`: the refused shapes now name a formal.
- No pass → not-pass among the ES5 files that spell `arguments`.

## Result

Local IR census (standalone, honest oracle, `scripts/ir-census/prepared-census.mts --harness real`) of the 573 ES5
files that spell `arguments`: base 298 passing (main 5f97e0aa and, for the 256 files that census had not reached,
a run on the same head) → branch 342 (base origin/main 28a3154e). Of the 44, 28 are this change (all at "arguments
object beyond arguments.length" before), 14 are #7927's bound [[Construct]] and 2 other main progress. No pass →
not-pass. 51 files stay at the refusal: their bodies name a formal, or the function is a declaration.

Adversarial review (fresh context): first verdict FAIL on two sloppy-mode miscompiles that Node confirmed (a top-level
`function a(){}` writes formal `a`; a nested direct `eval("a = 5")`) and a missing guard for specialised formals. All
three are fixed with refusal tests; the stale comment, the untyped definition and the count's ownership note are
fixed too.
