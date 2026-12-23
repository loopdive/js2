---
id: 8785
title: "Prepared IR path: one shared InstanceofOperator function instead of an inlined walk per `instanceof` site"
status: backlog
assignee: ttraenkler/claude
created: 2026-12-23
updated: 2026-12-23
priority: low
horizon: s
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: Backlog
related: [8589, 7560, 8547]
---

# #8785 — one shared InstanceofOperator instead of an inlined walk per `instanceof` site

## Problem

Since #8589, `instanceof` on the Prepared path is §13.10.2 InstanceofOperator in full: GetMethod(@@hasInstance), a
call of an object's own method, OrdinaryHasInstance, and a bound target's InstanceofOperator over its target
(`dynamic-function-operations.ts`, `dynamicInstanceof` / `hasInstanceSteps`). The whole walk is inlined at every
site, so a program grows with each `instanceof` it writes (measured with the #8589 review probes,
`.tmp/rv/{p,q}` in the #8589 worktree, main d92547eaee vs #8589's branch, 2026-12-23, Prepared standalone,
unoptimized):

| probe | main | #8589 | Δ | why |
|---|---|---|---|---|
| a29: ES5 `instanceof` of a bound function (`F.bind()`) | 55,134 (abort) | 56,493 (correct) | +1,359 | the bound target's walk |
| a30: `Symbol("x")` + 4 `instanceof` (incl. `1 instanceof {}`) | 69,324 | 69,372 | +48 | an object's own method is called where main aborted |
| b02: `Reflect.ownKeys` of unknown values + 2 `instanceof` | 93,890 | 94,016 | +126 | same |

test262's `Test262Error`, `isWritable` and `isConfigurable` each carry one site, so most files pay the inlined walk
once per helper (+133 B to +2,088 B per file in programs that call `bind`, #8589's 59-file measurement).

Second item, same walk: where a complete Function.prototype row holds the realm's @@hasInstance without the source
spelling `Symbol.hasInstance` (`Reflect.ownKeys(Function.prototype)`, or `Reflect.ownKeys` of an unknown value),
`instanceof` finds the realm's own method and calls it, which is the run-time abort "call through a value of a
built-in the realm cannot call" (#8589 review probe b01: node `truefalse`; main and #8589 both abort). The identity
test (`ordinaryHasInstanceTest`) runs only where the source spells the key. Gating it on `ProgramObjects.listsOwnKeys`
instead fixes b01 (+16 B) but holds @@hasInstance in every own-key-listing program with an `instanceof`, also where no
complete Function.prototype row exists: `Reflect.ownKeys(Array.prototype)` + `instanceof` grew +756 B, so #8589 did
not take it. The exact condition (the realm completes Function.prototype's row, `reachCompleteRows` in
`native-realm-requirements.ts`) is known only to the requirements, not to the legalization.

## Implementation Plan (draft, to measure before coding)

- Emit InstanceofOperator once per program as a program-private function (the pattern of the shared builtin caller,
  `LegalizationProgram.sharedBuiltinCaller`), and lower each site to a call of it; the bound-target recursion becomes
  a real call instead of a second inlined copy.
- Decide the identity test from the same "owner row complete" fact the requirements compute, exposed as a pure
  predicate both layers ask (no second copy of `reachCompleteRows`' rule).
- Acceptance: a29/a30/b02 at or below main's size, b01 correct, 0 pass→not-pass on the ES5 guard; code quality: one
  walk, no per-site copy, no duplicate completeness rule.
