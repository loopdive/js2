---
id: 9214
title: "Prepared path: built-ins that only the ordinary pipeline still answered"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: built-ins
es_edition: multi
goal: ir-full-coverage
related: [7354, 8813, 8897, 8903, 9176, 9198]
loc-budget-allow:
  # 2026-12-25 (#9214): one appended selector; the table has a single home.
  - src/runtime/contracts/native-realm-catalog.ts
---

# #9214 — Built-ins the IR path lost

## Problem

41 test262 files about built-ins passed on the ordinary pipeline, failed on the IR path and had no owner. Measured
2026-12-25 on main 41d010ca37 with the pull requests of #8897 and #8903 merged: all 41 fail
(`TEST262_COMPILER_PATH=ir`, standalone).

| Cause | Files |
|---|---|
| A. `Date.parse` is known by name but has no algorithm | 5 |
| B. A declared function that returns `Math` or `JSON` is refused: its type names no carrier | 6 |
| C. A callback that a built-in calls without a receiver reads a key of the global object, which the realm did not prepare for | 3 |
| D. `"abc".replace("b", "$1")`: a string search with a `$` in the replacement stops the program | 1 |
| E. A call of `%ThrowTypeError%` through a value | 1 |
| Texts for `eval`, `Function` and `$262.evalScript` (RegExp `source` 5, `Object.seal` of functions 5, new target 2, `Function` heritage 2, global code 2) | 16 |
| TypedArray `toReversed`, `toSorted`, `with` (#9198) 4; immutable buffers 3; Error text (#9176) 1; `AsyncFunction.x = 1` 1 | 9 |

## Implementation Plan

The last two rows belong to other work. The rest is five small gaps in mechanisms that exist:

| Cause | Module | Change |
|---|---|---|
| A | `program/dynamic-date.ts`, `dynamic-prototype-methods.ts` | `dateParse` beside `dateUTC`: ToString, then `js.object.date-parse`, the parser `new Date(text)` uses. The old source is `src/codegen/date-parse-native.ts`, whose body is the same shared one |
| B | `dynamic/source-dynamic-provenance.ts` | A pristine built-in read as a value is the dynamic value, as a TypedArray constructor was already; not as a member's receiver or a callee |
| C | `functions/receiverless-calls.ts` | A function passed as an argument may be called without a receiver, like one called by its name (#8813) |
| D | `program/string-search-replace.ts` | `replace` takes the substitution `replaceAll` has. The two share one `templateReplacement` and one `byReplacement`; a constant template decides at compile time whether it needs one |
| E | `dynamic-prototype-methods.ts` | `%ThrowTypeError%` joins the native getters, whose call the kernel runs itself |

Acceptance criteria: the 16 files of A to E pass, no file of the guard list is lost, programs without these features keep
their bytes, and no cause gets a second copy of a mechanism.

## Result

Measured 2026-12-25 with `TEST262_COMPILER_PATH=ir`, standalone, before the commits were split:

- Gap list (41): 0 pass before, 16 after, all of A to E. Guard list (150): 150 before and after.
- 167 further files about `%ThrowTypeError%`, `Date.parse`, `String.prototype.replace` and `replaceAll`, and Array
  callbacks: all pass but `ThrowTypeError/distinct-cross-realm.js`, which needs a second realm. There is no base run of
  these.
- `scripts/prepared-byte-identity.mts`, base against head: 804 of 805 programs keep their bytes. Program 445 (a `catch`
  that multiplies the caught value) grows by 12 bytes: its table from selector to intrinsic has a row for
  `%ThrowTypeError%`.
- Two pinned tests stated the old behaviour and changed: the catalog's list of implemented built-ins has
  `%Date.parse%`, and the call of `Date.parse` answers instead of trapping.

Left: the two last rows of the table above, and three gaps seen on the way, none of them in the list: an object
literal's method passed as a value that reads a key of the global object, a call of a returned `parseInt`, and
`globalThis.Array` in a program that prints a value that is not a string. A callback counts as called without a receiver
only where its name or the function itself is the argument: `[1].map(t ? f : null)` or a spread list still stops at the
abort. `Date.parse` answers NaN for texts the specification leaves to the implementation and V8 reads (`"Jan 1, 2000"`,
`"2020-01-01 10:00"`, one digit of a second's fraction), as `new Date(text)` does: both read by one parser.

`Date.parse` itself landed first with #9258; this branch takes that version.
