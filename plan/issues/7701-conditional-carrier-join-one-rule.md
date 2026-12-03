---
id: 7701
title: "IR conditional: one carrier-join rule; checker predicates only pick the arm hint"
status: in-progress
sprint: current
created: 2026-12-03
updated: 2026-12-03
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir, compiler
goal: ir-full-coverage
depends_on: [7686]
related: [7686, 7684, 7354]
---

# #7701 — IR conditional: one carrier-join rule; checker predicates only pick the arm hint

Follow-up of [#7686](./7686-prepared-conditional-dynamic-arm-join.md) (PR #7725), from its release review
(PR #7725, comment 7361578495).

## Problem

After #7686, `lowerConditionalBranches` (`src/ir/from-ast.ts`) joins a conditional on the dynamic carrier from the
LOWERED arm types (`joinsOnCarrier`, `src/ir/conditional-carrier-join.ts`) and owns the only per-arm box. Two older
triggers still decide the same join from the CHECKER or the scope, before the arms are lowered:

- `tryLowerDynamicConditionalValue` (`dynamicArm` / `isDynamicConditionalValueShape`, #7106 Stage 4, #7113, #7354
  L0c): one arm is bound to the carrier, the other is a literal or a `void` arm. Runs on every lane.
- `laneMixedConditional` (#7354 L0b): two primitive arms of different kinds, Prepared lane only.

Both end in `lowerCarrierConditional`, which no longer boxes: it only lowers each arm with a dynamic hint (and a
`void x` arm as "run `x`, yield the carrier's `undefined`"). So there are three places that answer "does this
conditional join on the carrier", and they can disagree.

The review also left three small items: the tuple `.map(...) as [IrValueId, IrValueId]` in
`lowerConditionalBranches`, a missing test row (tagged-dynamic arm against a bare dynamic arm, named in #7686's
acceptance), and wording nits in docs and messages.

## Implementation Plan

Target modules: `src/ir/from-ast.ts` (`lowerConditional`, `lowerConditionalBranches`, the two predicates) and
`src/ir/conditional-carrier-join.ts`. No new module.

### Target structure

Two questions, one owner each:

1. **Does the conditional join on the carrier?** Answered once, in `lowerConditionalBranches`, from the lowered
   arm types. No checker predicate answers it.
2. **With which hint is an arm lowered?** This has to be known before the arm is lowered, so it stays predicted.
   It is one decision in `lowerConditional`: "carrier arms" (dynamic hint, `void x` yields the carrier's
   `undefined`) or "typed arms" (f64, then the true arm's type). The surviving predicate is named for that (an
   arm-hint predicate), not for the join.

`lowerConditional` ends in ONE call of `lowerConditionalBranches` whose `lowerArm` is picked by that decision; the
early `tryLowerDynamicConditionalValue` return and the separate `laneMixedConditional` return go away as join
triggers. The #5092 exact-claim block is out of scope (its own proof and tamper hooks).

### What folds, what stays (to be confirmed by measurement, step 1)

These are expectations from reading the code on PR #7725's head `b3382b9f67`, not measurements.

| Trigger clause | Expectation | Why |
| --- | --- | --- |
| `dynamicArm`: call through a dynamic binding (#7354 L0c, Prepared lane) | folds | the call lowers dynamic under any hint, so the lowered-type join sees it; only the other arm's hint could differ |
| `dynamicArm`: identifier bound to the carrier, Prepared lane | folds when the other arm is a non-`void` literal that lowers to the same value under the typed hint | same reason |
| the same clause off the Prepared lane | stays | `joinsOnCarrier` is lane-gated; the ordinary pipeline's selector claims this shape (`dynamicConditionalValueArms`) and its bytes must not move |
| a `void x` arm | stays predicted | under a typed hint `void x` is the f64 NaN sentinel, not the carrier's `undefined`; the lowered types cannot tell the two apart |
| `laneMixedConditional` with an `undefined` / `null` arm | stays predicted, as a hint | under an f64 hint these lower to a sentinel of the SAME type as a number arm, so the lowered types agree and no join would happen, with a wrong value |
| `laneMixedConditional` with two arms whose lowered types differ under the typed hints (for example number vs string) | folds only if the join rule is widened from "one arm is dynamic" to "the types differ and both arms box" | decide from the measurement; widen only if every moved case keeps its answer and no claimed unit is withdrawn |

A clause folds only when, for every shape it covered, the result is byte-identical or a refusal correctly becomes a
compiled, correct answer. Anything else stays, with the reason in the predicate's doc comment (one line: why the
lowered types cannot decide it).

### Steps

1. **Measure first.** In `.tmp/`, for each clause above, compile a probe on the Prepared path (standalone) and on
   the ordinary pipeline with the clause disabled, and record in `## Result`: lowered arm types under the typed
   hints, whether the answer matches node, whether bytes match base. Base copies are taken with `git show HEAD:…`
   at the first edit, never `git stash`.
2. Restructure `lowerConditional` to the target structure, deleting each clause the measurement shows redundant.
3. Review item 1: replace the tuple `.map(...) as [IrValueId, IrValueId]` with a local helper called twice.
4. Review item 2: add the test row "tagged-dynamic arm against a bare dynamic arm" to
   `tests/issue-7686-prepared-conditional-dynamic-arm.test.ts`.
5. Review item 4: fix the wording nits listed in the review comment.

Reuse: `joinsOnCarrier`, `armOnCarrier`, `boxConcreteToDynamic`, `conditionalJoinArmFamily`,
`conditionalJoinFamily`. Duplicate removed: the checker-side join decision (wholly or in part, per the table).

### Code-quality criterion

- Exactly one place decides the carrier join (`lowerConditionalBranches`, lowered types). `grep` finds no second
  caller-side "is this a carrier conditional" return in `lowerConditional`.
- `lowerConditional` calls `lowerConditionalBranches` once (plus the untouched #5092 block).
- `src/ir/from-ast.ts` does not grow: no `loc-budget-allow` or `func-budget-allow` grant in this issue.
- No clause is kept "to be safe": each surviving checker clause names the lowered-type ambiguity that needs it.

## Acceptance

- Existing tests pass unchanged: `tests/issue-5092*`, `tests/issue-7354-l0b*`, `tests/issue-7354-d1*`, the #7354
  W / T / TY files, `tests/issue-7686-*`. A changed expectation is allowed only where a refusal correctly becomes a
  pass, and is listed in `## Result`.
- New row in the #7686 test: tagged-dynamic arm against a bare dynamic arm, answer equals node's.
- `npm run -s check:prepared-bytes` identical to base; `byte-diff-corpus --corpus sample` and `--corpus prepared`
  identical to base, or every difference explained in `## Result`.
- The chained source gates and `typecheck` pass, also with `LOC_GATE_BASE` on main's tip.
- A fresh adversarial review finds the code-quality criterion met; its verdict is recorded in the PR body.

## Result

(filled in by the implementation)
