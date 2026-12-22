---
id: 8360
title: "Prepared IR path: JSON.rawJSON, JSON.isRawJSON and JSON.stringify of a raw object"
status: done
assignee: ttraenkler/session-g
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7771, 8129, 8363, 8492]
# 2026-12-22: one row each in tables with no smaller unit: +12 the contract, +2 the brand, +3 the source fact.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
  - src/ir/objects/source-plain-objects.ts
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8360 — raw JSON

## Problem

`JSON.rawJSON(text)` makes a frozen object that holds the text of one JSON primitive; `JSON.stringify` writes that text
as it is. The realm holds both functions, but no call of either runs: they have no algorithm.

Measured 2026-12-22 on main `3639247a`, test262's runner, Prepared path, standalone, 21 files under `built-ins/JSON`
(all of `rawJSON` and `isRawJSON`, five `parse/reviver-*`): 11 pass.

## Implementation Plan

- **Functions:** two rows in `REALM_OBJECT_ALGORITHMS`, next to `JSON.parse`. `isRawJSON` is `argumentBranded`, as
  `isError` is. `rawJSON` is `dynamic-raw-json.ts`: ToString, the check of the first and last code unit, the realm's own
  parser for the validity, the object.
- **Object:** contract `js.object.create-raw-json`, body `raw-json-body.ts`: made, branded and frozen in one body.
- **Brand:** the sign bit of the flags word. PR 8509 takes 0x10000000. PR 8439, which uses that bit too, is to
  move its two brands to 0x20000000 and 0x40000000.
- **`JSON.stringify`:** one branch before the container, emitted only where the source names `rawJSON`.
- **One reader of a code unit and one test of a surrogate pair:** `positions().unitAt` and `pairAt`. They replace the
  copies in `dynamic-string-iterators.ts` and `regexp-global-match.ts`.

Acceptance:

- The programs of `tests/issue-8360-prepared-raw-json.test.ts` agree with node.
- `isRawJSON/basic`, `rawJSON/illegal-empty-and-start-end-chars` and `rawJSON/invalid-JSON-text` pass, none of the 21 is
  lost.
- Code quality: no third copy of the code-unit read, no second brand test.

## Not here

| File | Needs |
| --- | --- |
| `rawJSON/basic` | `JSON.stringify` of an object literal (#8492) |
| `rawJSON/bigint-raw-json-can-be-stringified` | BigInt literals |
| `rawJSON/returns-expected-object`, `parse/reviver-context-source-{array,object,primitive}-literal` | a call of `Object.getOwnPropertySymbols` |
| `parse/reviver-forward-modifies-object` | a captured variable of the module without a cell |

The texts of the SyntaxErrors are not V8's in every case. A name the source does not spell (`JSON["raw" + "JSON"]`), a
proxy of a raw object and `"toString" in raw` stop at the existing named aborts.

## Result

2026-12-22, main `3639247a` against this change: of the 21 files 11 pass before and 14 after, none lost.
