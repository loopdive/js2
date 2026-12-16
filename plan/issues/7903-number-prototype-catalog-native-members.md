---
id: 7903
title: "Number.prototype.toString and valueOf are listed native again in the realm catalog"
status: done
created: 2026-12-07
updated: 2026-12-07
completed: 2026-12-07
priority: medium
feasibility: easy
reasoning_effort: low
horizon: s
sprint: current
task_type: bugfix
area: runtime
goal: ir-full-coverage
assignee: ttraenkler/claude
related: [7007, 7561, 3518]
---

# `Number.prototype.toString` and `valueOf` are listed native again in the realm catalog

## Problem

`NATIVE_MEMBERS` (`src/runtime/contracts/native-realm-catalog.ts`) answers "is `parent.name` native" for the catalog
rows. It first spread one `["toString", "valueOf"]` entry per wrapper prototype (#7561) and later, since #7007
(PR #7939, merged 2026-12-07), had the key `"Number.prototype": NUMBER_DECIMAL_FORMAT_METHODS`. The later key replaced
the spread entry, so the catalog marked `%Number.prototype.toString%` and `%Number.prototype.valueOf%` `unavailable`.

Seen on main `4ae6f4d25b`: `tests/issue-3518-native-realm-requirements.test.ts`, row "retains the complete
Object/Function identity graph and unavailable algorithms", fails. The pinned list was also stale by four rows the
catalog rightly gained: `toFixed` and `toPrecision` (#7007), `Array.prototype.every` and `forEach`. The merge queue
does not run a root test whose file a PR does not touch, so the row went red unnoticed.

## Measurement (2026-12-07, main `4ae6f4d25b` against this branch)

A probe compiled eight programs on the Prepared path (`prepared-program-required`, standalone, the test262 runner's
options) and asserted node's answer, once right and once wrong:

| Program                                             | main                 | fixed    | binary sha |
| --------------------------------------------------- | -------------------- | -------- | ---------- |
| `new Number(5).toString()`                          | agrees               | agrees   | identical  |
| `Number.prototype.valueOf.call(new Number(7))`      | agrees               | agrees   | identical  |
| `(5).toString()`                                    | refused (see below)  | refused  | n/a        |
| `Number.prototype.toString.call(8)`                 | agrees               | agrees   | identical  |
| `typeof Number.prototype.toString` and `valueOf`    | agrees               | agrees   | identical  |
| `new Number(6) + 1`, `String(new Number(2))`        | agrees               | agrees   | identical  |
| `new Boolean(true).toString()`                      | agrees               | agrees   | identical  |
| `(1.5).toFixed(1)`                                  | agrees               | agrees   | identical  |

- **The defect is catalog-only.** No verdict and no emitted byte changes. A held family member's behaviour is `native`
  whatever its catalog implementation (`native-realm.ts`, the `intrinsics` map); the flag only feeds the
  `unavailable` list of the realm description, which had the two rows wrongly.
- `(5).toString()` at module level is refused on both trees with `method call .toString(...) on f64 not in slice 4`.
  That refusal is not caused by this defect and is not addressed here.
- `scripts/prove-emit-identity.mjs`: baseline written on main sources, `check` on this tree: IDENTICAL, 60 of 60.

## Implementation Plan

- **Module:** `src/runtime/contracts/native-realm-catalog.ts`, the `NATIVE_MEMBERS` literal only.
- **Shape:** every key of the literal is written out and nothing is spread in. A prototype listed twice is then a
  compile error (TS1117, "An object literal cannot have multiple properties with the same name") instead of a silent
  replacement. The three wrapper prototypes each read `WRAPPER_THIS_VALUE_METHODS` and add their own list.
- **Reuses:** `NUMBER_DECIMAL_FORMAT_METHODS`, `NATIVE_STRING_PROTOTYPE_ALGORITHMS`, `NATIVE_PROTOTYPE_METHODS`.
- **Removes:** the `Object.fromEntries` spread over `NATIVE_WRAPPER_CONSTRUCTORS`, the hand-written
  `"toString", "valueOf"` in the `String.prototype` line, and the `...NATIVE_PROTOTYPE_METHODS` spread whose
  `Object.prototype` entry the next line already replaced on purpose (the same override pattern).
- **Quality criterion:** no key of `NATIVE_MEMBERS` can be replaced without a compile error; the wrapper pair is
  written once; no new exported name; no size grant.
- **Tests:** the pinned list in `tests/issue-3518-native-realm-requirements.test.ts` gains the four stale rows, in
  catalog order as the run reports it. `tests/issue-7350-b3b0-wrapper-catalog.test.ts` pins the native members per
  wrapper and was red on main for the same reason (row "Number: the catalog lists the implemented methods…"); its
  Number list gains `toFixed` and `toPrecision`.

## Acceptance

- `tests/issue-3518-native-realm-requirements.test.ts` and `tests/issue-7350-b3b0-wrapper-catalog.test.ts` pass.
- `tests/prepared-number-decimal-format.test.ts` and the wrapper tests of #7561 and #7350 pass.
- Emitted bytes identical on the sample corpus.

## Test Results

Run on 2026-12-07 on this branch (base main `4ae6f4d25b`):

- `pnpm run -s typecheck`: exit 0.
- `tests/issue-3518-native-realm-requirements.test.ts`, `tests/issue-7350-b3b0-wrapper-catalog.test.ts`,
  `tests/issue-3518-native-realm-source-integration.test.ts`: 64 of 64 pass.
- `tests/prepared-number-decimal-format.test.ts`, `tests/issue-7561-wrappers.test.ts`,
  `tests/issue-7350-b3a-realm-wrapper-constructors.test.ts`: all pass.
- `check-loc-budget`, `check-func-budget`, `check-coercion-sites`, `check:oracle-ratchet`, `check:dead-exports`,
  `check:issues`: exit 0 each, no grant.
- `prove-emit-identity.mjs check` against a baseline of main's sources: IDENTICAL, 60 of 60.
