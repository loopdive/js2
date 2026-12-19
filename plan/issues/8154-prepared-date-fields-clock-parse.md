---
id: 8154
title: "Prepared IR path: Date.prototype component getters, Annex B getYear/setYear, the frozen native clock, Date.parse as a value"
status: done
assignee: ttraenkler/date
created: 2026-12-18
updated: 2026-12-19
completed: 2026-12-18
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: date
goal: ir-full-coverage
sprint: current
related: [7909, 8062, 7350, 8138]
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
  # 2026-12-18 (#8154): +16 lines (vs main 8fabe1580): the `js.object.date-component` row beside its sibling
  # `js.object.date-utc` row (same shape: an own civil helper and one body builder) and its imports. The body itself
  # lives in its own module (`date-component-body.ts`); splitting the resource table by family is outside this issue.
  - src/runtime/contracts/native-realm-catalog.ts
  # 2026-12-18 (#8154): +5 lines: the `parse` key of %Date%'s identity row, its appended selector and the native
  # Date.prototype members. The rows belong beside the Date family's rows; splitting the catalog is #7976.
---

# #8154 — Date fields, setYear, clock and Date.parse on the Prepared path

## Problem

ES5 census (`.tmp/es5/all.jsonl`, main da995e6f, 2026-12-18) and a re-run of the family on main 8fabe1580: 35 ES5
files fail on Date. Buckets on 8fabe1580:

| bucket | files |
| --- | --- |
| `d.getYear()` / `setYear` / getters: "call through a value of a built-in the realm cannot call" | 13 |
| `new Date()` / `Date.now()`: "Date clock and call forms are unavailable" | 7 |
| `%Date.prototype%` / `%Date%` unmodelled (for-in over Date.prototype, delete on %Date%) | 9 |
| `Date.parse` not reachable (value read) | 3 |
| string / ToPrimitive construction (`new Date("10/31/2010 08:00")`, `new Date({})`) | 4 |
| other (`Date.bind`, postfix update, `Date()` string) | 3 |

## Implementation Plan

Measured yield (family list `.tmp/family.txt`, 35 files, base 8fabe1580): see Result.

- **Component getters and setYear** (`src/ir/program/dynamic-date.ts`): one realm callable
  `js.object.date-component(time, component)` (`src/runtime/wasmgc/values/date-component-body.ts`) answers every
  field of a time value; local time is UTC, as for every native Date. The getters (`DATE_COMPONENT_GETTERS`,
  `src/shared/contracts/date-components.ts`) are one parameterised arm; `getYear` subtracts 1900. `setYear` reads the
  time value before ToNumber, then reuses `js.object.date-utc` (whose year mapping is MakeFullYear's 0-99 rule) with
  the time's fields, or Date.UTC's defaults for an invalid time (+0), then `js.object.set-date-time`.
  ThisTimeValue is one helper `thisTimeValue` shared with the existing `getTime` / `valueOf` / `setTime` arm.
- **Reuse, no second Date implementation:** the civil-from-days body and the packed-year/month-day decode move from
  `src/codegen/expressions/builtins.ts` into `src/runtime/wasmgc/values/date-calendar-bodies.ts`; the legacy helper
  and the Prepared runtime build the same body (legacy output unchanged: same instructions, same locals).
- **Clock (standalone-only policy until #8062):** a native standalone program holds no clock capability (#8062), so its time is frozen at the epoch, the same policy
  as the standalone async clock (`async.native.clock-zero`): `new Date()` creates time +0, `Date.now()` answers +0.
  `Date()` (call form) stays an abort, renamed to what it lacks (`Date.prototype.toString`).
- **Date.parse as a value:** `parse` joins %Date%'s identity row and its selector is appended (no earlier selector
  moves); its call stays the realm's named abort.
- **Gating:** the new rungs exist only where the program holds the Date family; the method names are gated by family
  (`FAMILY_PROTOTYPE_METHODS`), so no program without Date changes.
- **Quality acceptance:** no copy of an existing Date algorithm; one arm per method group, in the shape of the
  sibling `dateTimeMethod`; byte identity of the Prepared proving programs that do not use Date.

## Result

Measured with `scripts/ir-census/prepared-census.mts --harness real --jobs 1`, family list `.tmp/family.txt` (35 ES5
files), base main 8fabe1580 vs branch head 87d60cda7 (2026-12-18): **0 → 19 pass**. ES5 guard (1500 files) and
ES2015 guard (600 files): 0 reproducible losses.

Re-measured 2026-12-19 after the review fixes and the merge of main b4e8d25a7 (same tool, `--jobs 2`): family base
b4e8d25a7 0 / 35 → merged head 19 / 35; ES5 guard 1284 / 1500 and ES2015 guard 357 / 600 on the merged head, 0 lost
against the base rows (`.tmp/es5/main.jsonl` da995e6f, `es2015-base600.jsonl`, the family base on 8fabe1580).

Remaining gaps: for-in / delete over the identity-only %Date.prototype% / %Date% (needs @@toPrimitive modelled
and the prototype's methods held whole), Date string parsing (`new Date(string)`, `new Date({})`, `Date.parse`),
`Date()` / `Date.prototype.toString` formatting, `Date.bind`, and a clock capability (#8062).

## Review

Adversarial review (fresh context, 2026-12-18): verdict **ready**, with these findings.

| finding | resolution |
| --- | --- |
| should-fix: the frozen clock applies to every target, but legacy `--target wasi` reads `clock_time_get`; a Prepared WASI busy-wait would hang | Rebutted with evidence, documented. The Date legalization (`dynamic-date.ts`) runs only on the native dynamic lane (`nativeDynamicLane` in `source-dynamic-contracts.ts`: wasmgc + standalone). A Prepared WASI compile of `Date.now()` refuses at the front end (`identifier "Date" is not in scope`), so no WASI program reads +0. A target test inside `dynamic-date.ts` would be a branch for a case that cannot occur; the IR backend has no WASI clock import, and none is added. The comment on `FROZEN_CLOCK_TIME` and the plan state the freeze is standalone-only policy until #8062. A test row pins the WASI refusal as a tripwire: if WASI gains the dynamic lane it fails, and the clock policy must be revisited then. |
| nit: `setYear` has no return type | Fixed: `IrInstr[]`. |
| nit: blank line missing before `buildDateCivilFromDays`; narrating comment | Fixed: blank line; "The fix is floor semantics" reworded to state the decode. |
| nit: Result pointed at the lane report | Fixed: numbers inline with run and heads. |
| author's note: a Date reaching ToPrimitive aborts with the array message | Left: PR #8250 (branch `claude/es5-ir-builtin-values`) replaces that exact constant in `dynamic-value-chains.ts` with a Date message; changing it here would conflict. |

The reviewer's probes (`.tmp/review/`) all passed; the ones not already covered (own methods named like Date
getters, primitive construction) are added to `tests/issue-8154-prepared-date-fields.test.ts`.

## Merge-queue park (2026-12-19)

Run 50444375194 parked the PR on `tests/issue-7915-intrinsic-method-descriptors.test.ts` ("keeps a named constructor
alone …"), a file this PR edits. The case fails on clean main too since #8142 (PR #8250, `197afd828`), whose merge did
not run it: a wrapper constructor read as a value (`var ctor = String`) is now constructible through that value, so its
wrapper prototype and methods are reachable, and the run-time call of the descriptor query tests them. That is sound,
so the case now names `Array`, a non-wrapper constructor: its prototype is held only where the program reaches it
(checked both ways). The pinned `issue-1712-capture-closure-dispatch` and `issue-3520-closure-host-bridge-abi` failures
reproduce on clean main `a447ae8b9` (JS-host cases after #8057) and are not this PR's.

- 2026-12-19 merge with main after #8150: a call of `Date.parse` still traps, but in the method-call dispatcher
  instead of at `%Date%`'s identity row (#8150 pins a named constructor's statics); the test asserts the trap only.
