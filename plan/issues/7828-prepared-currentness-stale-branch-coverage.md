---
id: 7828
title: "Prepared requirement currentness checks lost their stale-after-issue coverage (#7704)"
status: done
created: 2026-12-05
updated: 2026-12-05
completed: 2026-12-05
priority: medium
feasibility: medium
horizon: s
sprint: current
task_type: test
area: ir
goal: ir-full-coverage
assignee: L7704/claude
related: [7704, 7761, 3518]
---

# Prepared requirement currentness checks lost their stale-after-issue coverage

## Problem

#7704 (PR #7777) makes every producer of prepared data freeze bottom-up. With
`JS2WASM_VALIDATE_PREPARED=1` it refuses a frozen root that holds a part that can
still change. Two rows edited a program *after* a successful issue. They could no
longer be written that way, so they were replaced by "refused at issue" rows:

- `tests/issue-3518-native-object-get-owner.test.ts`:
  `rejects stale actual %s provenance after a successful reservation and authentication`
  (`descriptor`, `instruction identity`).
- `tests/issue-3518-native-prototype-requirements.test.ts`:
  `refuses changed borrowed instructions after issuance`.

As a result, no test reached the stale branches of the object-access and prototype
currentness checks. The delta review of PR #7777 (head 377d74b6) found this.

## Finding

The stale branches can still run in production. `checkUnlessSettled` and the
`settledChecks` tables (`src/shared/contracts/settled-verdict.ts`) settle nothing
while `Object.prototype` or `Array.prototype` carries an extra own field
(`normalPrototypeState()` is undefined). In that state they never ask whether an
input can still change. So requirements issued over a program that can still change
are admitted and re-checked at every use.

`settledAtIssue` was the exception. It asked `isImmutable(input)` even in that state,
although the verdict could not settle. With validation on, that question threw the
#7704 invariant at issue, so the state that reaches the stale branches could not be
tested.

The branches of `checkCurrent` (`native-object-access-requirements.ts`) and of
`assertNativePrototypeRequirementsCurrent` (`native-prototype-requirements.ts`):

| branch | reachable by |
|---|---|
| `complete occurrence census changed` | a borrowed instruction replaced in its buffer |
| `borrowed source identities changed` | an occurrence's instruction replaced by an equal copy |
| re-derivation failures (e.g. `descriptor callable allocation changed across projection`) | a borrowed instruction's operands changed in place |
| `current object requirements differ` | a borrowed `create-null` changed in place to `create-default` |
| `current prototype requirements differ` | a borrowed `create-with-prototype` operand changed in place |
| `issued object requirements changed`, `issued prototype requirements changed` | **nothing**: the pack's own rows are the very objects of the snapshot they are compared with (spread into the frozen pack), whatever the freeze or validation state |

## Implementation Plan

- `src/shared/contracts/settled-verdict.ts`: `settledAtIssue` reads the shared
  prototype state first, the way `checkUnlessSettled` does. It asks `isImmutable`
  only when a verdict can settle. The verdicts are unchanged, because a changed
  prototype never settles. The one deliberate narrowing: with validation on and a
  shared prototype changed, issue no longer runs the bottom-up freeze check.
  `checkUnlessSettled` already skipped that check in the same state.
- Delete the two unreachable branches, `issued object requirements changed` and
  `issued prototype requirements changed`. A one-line comment records why only the
  re-derivation remains.
- `tests/helpers/shared-prototype-change.ts` holds one helper,
  `whileSharedPrototypeChanged(run)`. It replaces the inline probe in
  `tests/issue-7354-perf2-settled-checks.test.ts`.
- Restore the coverage under a changed shared prototype:
  - `tests/issue-3518-native-object-get-owner.test.ts`: the two stale-provenance
    rows, each pinned to its exact message;
  - `tests/issue-3518-native-prototype-requirements.test.ts`: one `it.each` over
    replaced or in-place edits, reaching the census, the object re-derivation and
    the prototype re-derivation branches.

Acceptance:

- Every stale branch of the two checks is either reached by a row that pins its
  message, or deleted.
- The gc sample byte-diff is IDENTICAL and `check:prepared-bytes` is identical.
- Code quality: one shared helper rather than per-file copies, and the restored
  rows follow their siblings' shape.

## Result

- The touched files pass:
  - `issue-3518-native-object-get-owner`: 65 tests;
  - `issue-3518-native-prototype-requirements`: 19 tests;
  - `issue-7354-perf2-settled-checks`: 16 tests.
- The restored rows run with validation on, the vitest default.
- Adversarial review of `ee4325bc`: **APPROVE**. Its two wording nits are folded in:
  - the comments now say the pack shares the snapshot's own objects;
  - this plan names the validation narrowing.
