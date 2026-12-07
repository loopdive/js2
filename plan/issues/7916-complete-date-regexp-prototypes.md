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
- **Pinning** (`src/ir/program/native-realm-requirements.ts`, `native-object-access-requirements.ts`):
  - The Date family's fixed `DATE_TIME_METHODS` pin becomes a `pinnedMembers` entry (`DATE_PROTOTYPE`, in
    `ARRAY_PROTOTYPE`'s shape: every Date contract holds the prototype, with `DATE_TIME_METHODS` always held).
  - **A prototype the family's `base` holds needs no `creates` test.** Date's and RegExp's `base` always hold their
    prototype, so any value of the constructor reaches it: `function f(C) { return C.prototype.toISOString } f(Date)`.
    Their `PinnedPrototype` entries (`DATE_PROTOTYPE`, `REGEXP_PROTOTYPE`) omit `creates`, and `pinnedMembers` then pins
    the members the program's keys name in every case. Before, it held none there, and with the row now complete the
    key read as absent, `undefined` where main aborts (adversarial review, finding 1). The Array, Object and wrapper
    entries keep their `creates` test, unchanged (delta review).
  - **A constant `prototype` get or descriptor query on a realm intrinsic records its receiver**
    (`receiverIntrinsicSelector`, before only on writes and deletes). `pinnedMembers` then asks whether that
    constructor's own prototype is addressed (`addressesPrototype`, formerly `mutatesPrototype`).
    `RegExp.prototype.toString` with no RegExp created otherwise held no member and aborted.
- **Effect on the other pinned families (wrappers, Array, Object).** Both pinning changes are in the shared table, so
  they reach these families too:
  - `var S = String; S.prototype`, and its descriptor, are now answered as node does, where main aborted (#7350's
    test moves those two rows to an agreement table).
  - `({}) instanceof S` still aborts: `instanceof` reaches the prototype without a constant `prototype` get.
  - Writes stay fixed: `S.prototype = 1` and `Object.defineProperty(S, "prototype", …)` still abort, as do writes to
    RegExp.prototype's `fixed` members (`exec`, the flag accessors), which have tests.
  - gc output: byte-identical (`byte-diff-corpus --corpus sample`), since the codegen does not read the catalog.
- **Symbol keys (later).** The rows are complete for string keys only; `Symbol.toPrimitive` and the RegExp `@@` methods
  are not catalog properties. No Prepared program can name a symbol key yet, so nothing reaches them; the slice that
  admits `Symbol` must add them (recorded on #7915).
- **Catalog soundness** (adversarial review, findings 2 and 3):
  - Annex B.2.3.3's `toGMTString` is `toUTCString` itself, a property of the prototype rather than its own row.
  - `toTemporalInstant` (Temporal, not ES2026) leaves the row.
  - RegExp's members take Date's `{ methods, legacy }` shape (`REGEXP_PROTOTYPE_MEMBERS`).

**Acceptance:** #7915's S1 criteria. They are:
- gc byte-diff IDENTICAL;
- acorn M1 and M2 green;
- no ES5 regressions;
- Prepared size reported (median and max);
- before/after test rows (`tests/issue-7916-complete-date-regexp-prototypes.test.ts`);
- a fresh adversarial review recorded in the PR.
