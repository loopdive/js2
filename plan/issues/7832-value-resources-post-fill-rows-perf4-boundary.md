---
id: 7832
title: "Main red: native value `rejects post-fill body/locals/initializer drift` expects the per-query audit #7378 removed"
status: done
completed: 2026-12-05
assignee: L7704/claude
created: 2026-12-05
updated: 2026-12-05
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: tests
goal: ir-full-coverage
sprint: current
related: [3518, 7354, 7378, 7827]
---

# #7832 — Native value post-fill drift rows expect the removed per-query audit

## Measurement (main `c35939c1`, 2026-12-05)

`tests/issue-3518-native-value-resources.test.ts` fails 3 of 57 tests, all in
`native value producer completion authority`. Each fails with "expected [Function]
to throw an error":

- `rejects post-fill body drift via completion accessor`
- `rejects post-fill locals drift via completion accessor`
- `rejects post-fill initializer drift via completion accessor`

The first bad merge is #7378 `95446a21` (#7354 Perf4). On its first parent
`43eaa761`, the 4 post-fill rows pass. On the merge, 3 fail and 1 passes. This is
the same cause as #7827.

## Root cause

Each row fills the values pack and gets a successful `requireCompletedNativeValues`.
It then edits completed content in place and expects a second
`requireCompletedNativeValues` to throw. The edits are:

- a function body (`boxNumber`);
- a function's locals (`unboxNumber`);
- a global initializer (`undefined`).

- **What changed.** #7378 moved the audit of completed physical content from every
  ledger query to the phase boundaries (freeze, seal and the validator stage). That
  was intended: it saved about 18 s per realm compile. The query no longer re-walks
  filled bodies, so the second call returns the pack.
- **The contract is unchanged.** The next boundary refuses each drift by name and
  fails the transaction (measured on `c94975ba`):
  - `seal()` → "altered completed function … :box-number" (body);
  - `seal()` → "altered completed function … :unbox-number" (locals);
  - `seal()` → "altered completed global … :undefined" (initializer).
  `verifyLayout()` gives the same messages. So the premise "the query refuses it" is
  outdated, not the detection.
- The fourth row, `type`, changes a type descriptor's data. The query still refuses
  that change ("native value resources: altered primitive layout"), and the row passes.

## Implementation Plan

- `tests/issue-3518-native-value-resources.test.ts` only, in the shape of #7827:
  - `type` stays a query row, now pinned to "altered primitive layout";
  - `body`, `locals` and `initializer` become one `it.each`. It asserts the refusal at
    `seal()`, with the audit's message and the drifted resource's key, and that the
    transaction ends `failed`.
- No `src/` change.

Acceptance:

- `tests/issue-3518-native-value-resources.test.ts`: 57/57.
- No `src/` or `scripts/` change, so no compiled output can change.

## Result

- `tests/issue-3518-native-value-resources.test.ts`: 57/57.
