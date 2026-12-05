---
id: 7828
title: "Prepared requirement currentness checks lost their stale-after-issue coverage (#7704)"
status: backlog
created: 2026-12-05
updated: 2026-12-05
priority: medium
feasibility: medium
horizon: s
sprint: backlog
task_type: test
area: ir
goal: ir-full-coverage
related: [7704, 7761, 3518]
---

# Prepared requirement currentness checks lost their stale-after-issue coverage

## Problem

#7704 (PR #7777) makes every producer of prepared data freeze bottom-up and, with
`JS2WASM_VALIDATE_PREPARED=1`, refuses a frozen root whose parts can still change.
Two rows that edited a program *after* a successful issue could therefore no longer
be expressed and were replaced by "refused at issue" rows:

- `tests/issue-3518-native-object-get-owner.test.ts`:
  `rejects stale actual %s provenance after a successful reservation and authentication`
  (`descriptor`, `instruction identity`). It expected
  `requireNativeObjectGetReservations` to throw `/stale|changed|detached/`.
- `tests/issue-3518-native-prototype-requirements.test.ts`:
  `refuses changed borrowed instructions after issuance`. It expected
  `assertNativePrototypeRequirementsCurrent(pack)` to throw.

No test now reaches the stale or changed branches of those currentness checks.
Found by the delta review of PR #7777 (head 377d74b6).

## Question to settle

The question is whether those branches can still run.

- With validation on, a program that can still change is refused at issue: #7761's
  owner index asks the census first.
- With validation off, the producers' bottom-up freeze makes the borrowed data
  immutable.

If no input can reach the stale branches, they are dead defensive code and should be
removed. If an input can reach them (a decoded program, or a path that freezes only
the top), add a row that reaches them through that input.

## Implementation Plan

1. List the currentness checks that compare a re-derived census against the issued
   one, for example `checkCurrent` in `native-object-access-requirements.ts` and the
   prototype and object-get reservation checks. For each, find whether any producer
   can hand it data that changes after issue.
2. Reachable branches: add one test row per branch, using an input that reaches it
   without breaking the bottom-up rule.
3. Unreachable branches: remove them and their error texts, in one PR, with the
   argument recorded here.

Acceptance:

- Every stale or changed branch is either covered by a test or deleted.
- No gc byte change; prepared-bytes identical.
