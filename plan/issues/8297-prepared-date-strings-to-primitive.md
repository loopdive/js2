---
id: 8297
title: "Prepared IR path: Date's strings — Date(), Date.prototype.toString, ToPrimitive of a Date, new Date(string | object)"
status: done
assignee: ttraenkler/claude-es5
created: 2026-12-21
updated: 2026-12-21
completed: 2026-12-21
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: date
goal: ir-full-coverage
sprint: current
related: [8154, 7909, 8062]
---

# #8297 — Date's strings on the Prepared path

## Problem

On the Prepared standalone path every Date value that meets a string aborts at run time
(`unreachable in __js_value_unsupported_at`): `Date()` (call form), ToPrimitive of a Date (`date + date`,
`'x' + date`, `String(date)`, `+date`), and `new Date(v)` of a string or a non-Date object. The realm has no
Date formatter and no Date parser, although the legacy compiler has both in pure Wasm
(`__date_format_string`, `__date_parse`).

Measured on main 702ed062d0 (2026-12-21), scoped IR run (`TEST262_COMPILER_PATH=ir`, standalone, quickjs eval
engine), the 10 ES5 files of the census cluster C-date: **0 / 10 pass**.

| file | abort reason |
| --- | --- |
| `built-ins/Date/S15.9.2.1_A1.js`, `_A2.js` | Date called as a function needs Date.prototype.toString |
| `annexB/.../getYear/nan.js`, `setYear/this-time-nan.js` (`new Date({})`) | Date construction needs string parsing or ToPrimitive |
| `built-ins/Object/defineProperty/15.2.3.6-4-413/415/589/591.js` (`new Date("10/31/2010 08:00")`) | same |
| `language/expressions/addition/S11.6.1_A2.2_T2.js`, `harness/assertRelativeDateMs.js` | ToPrimitive of a Date: Date.prototype's conversions, which the realm lacks |

## Implementation Plan

Target structure (standalone only; no host import):

1. **One Date formatter and one Date parser, shared by both compilers.** The bodies of the legacy
   `__date_format_string` (`src/codegen/expressions/builtins.ts`, one 450-line function) and `__date_parse`
   (`src/codegen/date-parse-native.ts`, one 970-line function) move into the shared native runtime as pure builders:
   `src/runtime/wasmgc/values/date-format-body.ts` (`buildDateFormatString(layout, civilFromDays)`) and
   `src/runtime/wasmgc/values/date-parse-body.ts` (`buildDateParse(layout, flatten, daysFromCivil)`), split by concern
   (writers, fields, per-format arms; scanner primitives, ISO arm, RFC 2822 / toString arm, validation, compose) into
   functions far below the 300-line ceiling. The legacy helpers keep only their registration and call the builders;
   their output is unchanged (same instructions, same locals), checked by compiling Date programs before and after.
   Duplicates removed on the way: the parse prelude is `flattenStringParam` (`string-flatten-bodies.ts`); the
   twelve-deep month-name chain, the year writer's digit loop and the abbreviation writer's character loop become the
   writers they copy; the three legacy copies of `DATE_FORMAT_MODE_TO_STRING = 2` import the shared constant.
2. **Two realm callables** beside the Date rows, declared in `ordinary-object-callables.ts` and listed in the
   manifest and in the Date family's contracts:
   `js.object.date-to-string(time) -> string` (ToDateString, §21.4.4.41.4: "Invalid Date" for NaN, else the
   toString format; local time is UTC, as for every native Date) and `js.object.date-parse(string) -> time`
   (§21.4.3.2; NaN where the string is not recognised). Their calendar helpers are the rows' existing own helpers
   (`civil-from-days`, `days-from-civil`): an own helper object listed by several rows is reserved once, and an own
   helper may call the row's earlier own helpers (the formatter calls civil-from-days). `native-source-objects.ts` is
   at its size budget, so the seven Date rows and their helpers move to their own row module,
   `native-realm-dates.ts` (`DATE_ROWS`, spread into the table like the collection, generator and promise rows).
   Its keys are typed by one list, `DATE_CONTRACTS` (`date-components.ts`), which the Date family's requirements also
   use instead of their own copy of the seven names.
3. **IR (`src/ir/program/dynamic-date.ts`):** `Date()` answers ToDateString of the frozen clock (+0, #8062);
   `new Date(v)` copies a Date's time value, else takes ToPrimitive(v) (no hint, the conversions' `primitiveOf`, now
   given to the static builders) and parses a String or ToNumbers any other primitive. Date.prototype's `toString`
   and `valueOf` join `conversionMethods` (`dynamic-builtin-methods.ts`) as one arm in the shape of the BigInt and
   Symbol arms, so OrdinaryToPrimitive, a method call and the built-in caller share it; the time-value rung group no
   longer lists `valueOf` (no duplicate rung). ThisTimeValue stays the one brand check (`thisTimeValue`, which is
   the shared `requireBrand` of `dynamic-builtin-methods.ts`).
4. **ToPrimitive (`ordinary-to-primitive.ts`):** a Date's default hint is String (ES5 §8.12.8 [[DefaultValue]],
   Date.prototype[@@toPrimitive] §21.4.4.45): the Date test now picks the method order instead of aborting; the
   `unsupported` builder and its reason go. `primitiveOf` takes the hint: `+` and loose equality ask for default,
   the relational operators for number (IsLessThan), so a Date adds as its string and orders by its time value.
5. **Realm:** `Date.prototype.toString` is native and pinned with the Date family (implicit conversions read it).

Reused: `thisTimeValue`, `identityTest`, `conversionMethods`, `primitiveOf`, `splitKinds`, `branded`,
`flattenStringParam`, `buildDateCivilFromDays`, `buildDateDaysFromCivil`, the kernel operands' `text` (a realm string
literal).

Acceptance:

- Correctness: the 10 files pass; their test262 directories (ES5 and ES2015 files of `built-ins/Date`,
  `annexB/built-ins/Date`, `built-ins/Object/defineProperty`, `harness`, `language/expressions/addition`, 1413 files)
  lose no pass; Node (TZ=UTC) agreement tests for the new paths. (Since #8057 the gc target compiles as standalone,
  so there is no separate JS-host output to keep byte-identical.)
- Code quality: no second Date algorithm (one formatter, one parser, one ThisTimeValue); every new or moved function
  under 300 lines; the Date conversion arm in the same shape as its sibling family arms; no dead parameter or
  unreachable branch; no new abort reason.

## Results

### After the review fixes (final)

Measured 2026-12-21 20:31 to 20:52 UTC, both sides at the same time, each with bundles rebuilt from its own tree
(`pnpm run build:compiler-bundle && pnpm run build:runtime-bundle`, 20:10 UTC): IR path (`TEST262_COMPILER_PATH=ir`),
standalone, quickjs eval engine, `TEST262_ORACLE_MODE` unset, 120 s compile ceiling (`TEST262_COMPILE_TIMEOUT_MS`),
`tests/test262-chunk-dynamic.test.ts` with a path filter. Base = main `1aec7901c6`; head = this branch `585f3f919b`
(review fixes `cc565a9f07` with that main merged). No compile timeout on either side.

| set | base | head |
| --- | --- | --- |
| the 10 target files | 0 / 10 | **10 / 10** |
| the 209 files of the five directories (ES5 and ES2015) that name `Date`, plus `language/expressions/addition` | 154 pass, 53 fail, 2 compile error | **175 pass**, 32 fail, 2 compile error |
| relational and equality operators' ES5 and ES2015 files (225; the hint change) | 219 pass, 6 compile error | 219 pass, 6 compile error (the same files) |

- 21 fail → pass, **no pass → not-pass**: the ten targets and eleven ES2015 `built-ins/Date/value-*` files
  (`new Date(object)` through ToPrimitive).
- Scope: the other 1204 of the 1413 neighbour files do not contain `Date` and were not rerun after the review. The
  review fixes change the Date parser, `new Date(value)` of a function, the Date rows' helper reservation and the
  ToPrimitive hints' plumbing (whose `+`, `==` and relational choices are unchanged, checked by the 225 files).
- Legacy compiler, Date programs (`.tmp/date/legacy-bytes.mts`, 7 programs × gc / standalone / WASI, base `1aec7901c6`
  vs head): formatting, `Date()`, concatenation and `String(any)` programs compile to identical binaries. Programs that
  parse a Date string grow by 14 bytes with the IR inliner off (`JS2WASM_IR_INLINE=0`: the 24:00 and -000000 checks)
  and by 21 to 22 bytes (gc, standalone) or 141 to 142 bytes (WASI) with it on: base's `__date_parse` reused
  instruction arrays, which `ir-inline.ts` leaves opaque, and the shared builder's tree lets the inliner inline
  `__str_flatten` and days-from-civil into it. The review's −4-byte sample was a different program.
- Prepared byte identity (`scripts/prepared-byte-identity.mts`, the 805 proving programs, none of which holds a Date;
  748 compile): identical between base `1aec7901c6` and head, and identical to the pre-review head, so the own-helper
  restructure (Q1) and the hint plumbing (Q5) change no other program's output.

### Fixed in both compilers (the legacy `__date_parse` builds the same body)

- The parser's `skipWhile` loop branched to its `if`, not to the loop (`br 0`, now `br 1`), so it skipped one code
  unit: the zone after `GMT` / `UTC` letters was ignored (`"… GMT+0100"` read as UTC) and a run of two spaces made an
  Invalid Date. Present on main in `__date_parse`.
- `T24:mm` with non-zero minutes, seconds or milliseconds, and the expanded year `-000000`, are Invalid Dates
  (§21.4.1.32). Present on main.
- The weekday test read the code units at `i + 3` and `i + 4` but checked only `i + 4 <= len`, so a four-code-unit
  string starting with a letter (`new Date("nope")`, `"Tue,"`) read past its end and trapped. It now gives an Invalid
  Date, which also makes the last case of `tests/issue-2678.test.ts` pass (it fails on main).
- The parser's two dead locals (`ndig`, never used; `hasTime`, only written) are gone.

### Earlier measurement (pre-review head, superseded)

Base main `702ed062d0`, head `b295754d45` / `bf1a307488`, all 1413 neighbour files: 1312 → 1333 pass, the same 21
fail → pass, no pass → not-pass. The fresh-context review (P1) found that the head bundle was built at 17:10:33,
before `bf1a307488` was committed (17:16) and before the two main merges, so those head figures may not be from the
stated commit; the final figures above replace them.

### Tests

`tests/issue-3518-native-realm-requirements.test.ts`: the expected list gains `%Date.prototype.toString%`, plus four
intrinsics main's realm already holds but the list lacked (`%Array.prototype.toLocaleString%`, `%Symbol.for%`,
`%Symbol.keyFor%`, `%get TypedArray.prototype.Symbol.toStringTag%`); the test fails on base `702ed062d0` without them.

Vitest on `cc565a9f07`: `issue-8297` (4 cases; the `new Date(value)` case now also covers `GMT+0100`, `GMT-0130`,
`UTC+01:00`, double spaces, `24:00` / `24:30` / `24:00:00.001`, `±000000` and `new Date(function)`), `issue-8154`,
`issue-3518-native-realm-requirements`, `issue-2164` (5 files), `issue-2678`, `issue-7777`, `issue-7934`,
`issue-7354-l0a-relational`, `issue-3518-native-add-default-hint`, `issue-3518-native-to-primitive-bodies` pass.
Two cases fail identically on main `1aec7901c6`: `issue-2164-iso` "toJSON returns null for an Invalid Date" and
`issue-7354-fa-function-values` "… in a source that lets the global object escape".

Not done:

- A call of `Date.parse` still aborts on the Prepared path (#8154 asserts it). The realm now has the parser
  (`js.object.date-parse`), so modelling the call is a small follow-up.
- The parser reads ISO, RFC 2822 and `toString` forms only. `new Date("10/31/2010 08:00")` is an Invalid Date (Node:
  a local time). The four `defineProperty` targets only store the Date, so they pass.
- `new Date({ valueOf: function () { … } })` with the literal written inline is a front-end compile error (contextual
  typing of the literal); a variable holding the object works.
- Date.prototype's `@@toPrimitive` is still unmodelled (#8323). In a program that admits Symbol, ToPrimitive first
  reads `@@toPrimitive` from the Date, and that lookup reaches the unmodelled `%Date.prototype%`: every `+`, `==` or
  `String()` of a Date traps there (the review's probe). In any program, an object that only inherits from
  Date.prototype converts in the numeric order, since ToPrimitive tells a Date by its brand.
- `new Date(fn)` in a program that admits Symbol still aborts on the function's source text: a function's own
  `@@toPrimitive` would observe the hint, so the default variant is kept there (#8324).

## Review

Self-review against the plan's quality criteria, fixed on the branch: the Date contracts were listed twice (the
requirements and the backend rows), now one `DATE_CONTRACTS`; a second brand check in `dynamic-date.ts`, now the shared
`requireBrand`; the parser's dead locals; the weekday bound.

Fresh-context adversarial review (2026-12-21, given the diff and the plan): verdict **changes requested**, 3 major-or-
correctness and 7 quality findings. Each is resolved on the branch in `cc565a9f07` or rebutted:

| id | finding | resolution |
| --- | --- | --- |
| S1 (major) | `skipWhile`'s `br 0` targets the `if`: zones after GMT ignored, two spaces → Invalid Date (also on main) | Fixed: `br 1`; tests for `GMT+0100`, `GMT-0130`, `UTC+01:00`, double spaces; legacy changes noted above |
| Q1 (major) | `OwnHelper.body`'s `own` handles coupled by position to the row's list | Fixed: a helper names what it calls (`needs: [CIVIL_FROM_DAYS]`) and gets those functions in its own order; the pack keeps one `helpers` map (reserved once, needs first) and fills from it; the row lists only `DATE_FORMAT`; `OwnReservation` and `filledOwn` are gone |
| S2 | `new Date(fn)` aborts with "+ of a function …" | Fixed where no `@@toPrimitive` exists (no Symbol): `valueTime` takes the function's number variant, whose NaN equals the parse of any source text; with Symbol the abort stays (#8324) |
| S3 | a Symbol-admitting program traps on any Date conversion | Not-done bullet restated precisely; follow-up #8323 (Date.prototype[@@toPrimitive]) |
| S4 | `T24:30` and `-000000` accepted (also on main) | Fixed in `validated()` and the ISO year arm; tests added |
| Q2 | `dateTime` filter's type predicate hard-codes the survivors; comment narrates | Fixed: the predicate's type is derived (`Exclude<…, "valueOf">`), the comment says why `valueOf` has no rung. Not split into two source lists: `DATE_TIME_METHODS`' order fixes the catalog's member order, which other programs' output depends on |
| Q3 | `receiverKinds` unpack repeated in every `BuiltinCall` caller | Fixed: `thisTimeValueOfCall(b, call, access, result)`; `dateMethodAnswer` keeps the kinds-taking form |
| Q4 | name tables exported from the formatter; two sign tests; `C_DASH` alias | Fixed: `DATE_WEEKDAY_ABBR` / `DATE_MONTH_ABBR` in `date-components.ts`; one `peekSign()`; `C_DASH` dropped |
| Q5 | `primitiveOf` silently overrides its hint for functions | Fixed at the seam: `primitiveOf` takes `PrimitiveHints` (`{ object, function }`, `DEFAULT_HINTS`, `RELATIONAL_HINTS`), so each site states both choices and why; the variant redesign that separates the source-text answer from the hint is #8324 |
| P1 | test262 head figures from a stale bundle; legacy byte sentence; stale gc acceptance line | Re-measured with bundles rebuilt on both sides (Results above, base `1aec7901c6`, head `585f3f919b`); legacy byte delta re-measured; the gc byte-identity line is dropped from the plan and acceptance |

The review's own verdict on the fixes has not been re-run; the lead's delta review is owed before `hold` is removed.
