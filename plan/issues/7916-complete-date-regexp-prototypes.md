---
id: 7916
title: "Native realm: complete Date.prototype and RegExp.prototype rows (#7915 S1)"
status: in-progress
sprint: current
created: 2026-12-07
updated: 2026-12-07
priority: high
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir, runtime
goal: ir-full-coverage
horizon: s
assignee: "ttraenkler/L7704"
parent: 7915
related: [7915, 7350, 7739, 7826]
# 2026-12-07: id reserved for ttraenkler/L7704 by the lead; S1 of the #7915 plan (PR #7974).
---

# #7916: complete Date.prototype and RegExp.prototype rows

Slice S1 of [#7915](./7915-native-realm-complete-intrinsic-rows.md). The problem, the measurements and the design are
in #7915's plan; this issue records S1's implementation and its results.

## Implementation Plan

See #7915, "Shared representation" (pieces 1 and 2), "Yield" (experiments 1–3) and the S1 row. In brief:

- **Catalog** (`src/runtime/contracts/native-realm-catalog.ts`):
  - `%Date.prototype%` and `%RegExp.prototype%` drop `identityOnly`; RegExp's `fixed` list stays.
  - Date.prototype's member lists move to module level (`DATE_PROTOTYPE_MEMBERS`, in `WRAPPER_MEMBERS`' shape), so
    `dateRows` and `NATIVE_VALUE_INTRINSICS` read one list.
  - The new member values are appended to the positional `NATIVE_VALUE_INTRINSICS`.
  - Annex B `RegExp.prototype.compile` joins the RegExp row as a legacy member. Once the row is complete, an absent
    key reads as absent rather than trapping, so the row must name every string key it has.
- **Pinning** (`src/ir/program/native-realm-requirements.ts`):
  - The Date family's fixed `DATE_TIME_METHODS` pin becomes a `pinnedMembers` entry (`DATE_PROTOTYPE`, in
    `ARRAY_PROTOTYPE`'s shape: every Date contract holds the prototype, with `DATE_TIME_METHODS` always held).
  - `pinnedMembers` no longer returns early for a program that reads a constructor's `prototype` without creating an
    object of it (`RegExp.prototype.toString` with no RegExp in the program). Before, such a read held the prototype
    but none of its members, so a member read aborted.

**Acceptance:** #7915's S1 criteria. They are:
- gc byte-diff IDENTICAL;
- acorn M1 and M2 green;
- no ES5 regressions;
- Prepared size reported (median and max);
- before/after test rows (`tests/issue-7916-complete-date-regexp-prototypes.test.ts`);
- a fresh adversarial review recorded in the PR.
