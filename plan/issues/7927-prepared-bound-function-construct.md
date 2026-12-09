---
id: 7927
title: "new on a bound function on the Prepared path"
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
related: [7560, 7844]
---

# new on a bound function on the Prepared path

## Problem

`new F(…)` where `F` is a bound function (`f.bind(…)`, `Function.prototype.bind.call(f, …)`) is the run-time abort
"new on a bound function" in `dynamicConstruct` (`src/ir/program/dynamic-function-operations.ts`): #7560 gave a bound
function its [[Call]] through the realm's caller, but not its [[Construct]] (§10.4.1.2). The ES5 Prepared census of
2026-12-08 (main 5f97e0aa, local, standalone, honest oracle) has 15 files at that abort, all under
`built-ins/Function/prototype/bind/` (`15.3.4.5.2-4-1` … `-14`, `S15.3.4.5_A5`).

## Implementation Plan

- `dynamic-function-operations.ts`: the [[Construct]] chain (bound test, held non-constructors, IsConstructor, the
  new object, the object-result rule) becomes `constructChain(b, instr, callee, invoke, bound)`, parameterised by how
  it calls the constructor (`Invoke`) and by the bound function's arm. A site's own [[Construct]] invokes through
  the dispatcher's `js.closure.call:N`, as before. The bound arm (`boundConstruct`) reads the record's target, splices
  the bound arguments before the site's (`js.closure.arguments`, the splice `call`/`apply`/the bound [[Call]] use) and
  runs the same chain on the target with `js.closure.apply-arguments` as its call: the target's `prototype`, its
  IsConstructor (a bound accessor is the TypeError), and new.target = the target. A target that is itself bound is
  the run-time abort (no ES5 file has one). So is a held built-in target: the splice would call it as [[Call]], so the
  invoke step tests for a source closure first (`js.object.has-source-closure-layout`) and aborts by name otherwise.
- The site's arguments must be an argument vector for the splice: a new closure-invocation family
  `js.closure.vector:N` (`closure-invocation-callables.ts`, next to `publish-extras:N`), reserved and filled in
  `native-invocation.ts` as `__closure_vector_N`. Its body shares `packVector` with `publish-extras:N`
  (`closure-invocation-bodies.ts`) instead of a second vector builder. `native-invocation-requirements.ts` collects
  its arities; the two arity lists share one helper (`aritiesOf`).
- `argumentOf` (element i of an argument vector) and `callSpliced` (Call over a spliced vector) move from
  `dynamic-function-methods.ts` to `dynamic-realm-calls.ts`, next to `argumentCount`, so the construct module uses
  them without an import cycle and the bound [[Construct]] shares the bound [[Call]]'s splice.

Quality criterion: no second construct path; the bound and the direct [[Construct]] are one chain with two invoke
steps.

## Acceptance

- `tests/prepared-bound-construct.test.ts`: bound arguments then the site's, the prototype and `instanceof` of the
  target, the object-result rule and `this`, a bound accessor's TypeError (Node agreement), the nested bound abort.
- The 15 files pass; no pass → not-pass among the ES5 files that spell `bind`.

## Result

Local IR census (standalone, honest oracle, `scripts/ir-census/prepared-census.mts --harness real`) of the 126 ES5
files that spell `bind`: base 98 passing (main 5f97e0aa, 2026-12-08) → branch 112 (base origin/main 79a6ce0b), +14,
no pass → not-pass. The 14 are `built-ins/Function/prototype/bind/15.3.4.5.2-4-1` … `-14`; `S15.3.4.5_A5` now stops
later, at `bind.apply` through the realm's caller (a different gap).

Adversarial review (fresh context): first verdict FAIL on a copied splice (`callSpliced`), now shared; the other
findings (one `typeError` arm, a `siteVector` helper, the named abort for a held built-in target, its test) are
fixed. Accepted cost: in a program that spells `bind`, each `new` site through a value inlines the construct chain a
second time for the bound target. A shared run-time "construct over an argument vector" body would fold both copies;
it is left for when a size measurement shows it matters.
