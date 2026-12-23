---
id: 8588
title: "Prepared: Annex B String.prototype HTML methods (CreateHTML) and Number.prototype.toExponential"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: feature
area: compiler
sprint: current
goal: ir-full-coverage
# 2026-12-22: one realm-callable row (the table every realm string callable is bound in), and the HTML method table and
# the formatter modes beside the catalog lists they feed (the 13 hand-written legacy rows now derive from the table).
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
  - src/runtime/contracts/native-realm-catalog.ts
---

# Annex B String HTML methods and `toExponential` on the Prepared path

## Problem (measured)

Census 2026-12-22 on main `6609241946` (`/home/user/lanes/w15/report.md`, families 1h and 1i), Prepared IR standalone:

- `annexB/built-ins/String/prototype/{anchor,…,sup}`: 52/82 pass. 13 files are compile errors
  (`method call .big(...) on string not in slice 4`: a direct `'_'.big()`), 17 abort at run time (`call through a
  value of a built-in the realm cannot call`: `String.prototype.big.call(x)`). The catalog declares the 13 methods
  (`algorithms: ["CreateHTML"]`) but the realm holds no body for them.
- `built-ins/Number/prototype/toExponential`: 4/15 pass; the same two causes.

## Implementation Plan

**Where the refusals come from.** A held String.prototype method is a name in `NATIVE_STRING_PROTOTYPE_ALGORITHMS`
(`src/runtime/contracts/native-realm-catalog.ts`). That one list admits a direct call on a primitive receiver
(`primitiveRealmMethodCall`), installs the identity rung of a call through a value (`heldBuiltinRungs`), and selects
the algorithm row (`stringMethod`, `src/ir/program/string-method-algorithms.ts`). The Number decimal formats are
`NUMBER_DECIMAL_FORMAT_METHODS`, lowered by `numberDecimalFormat` (`src/ir/program/dynamic-number-format-methods.ts`).
Draft PR #8358 removes the `not in slice 4` refusal for every primitive receiver. This change does not need it, because
held names are already routed through the realm on main, and it does not duplicate it.

**Structure.**

- One table: `STRING_HTML_METHODS` (method → tag, attribute) in the catalog. The catalog's 13 `legacy` rows, the held
  list, and the legacy codegen's `htmlWrapperFor` (`src/codegen/html-wrapper-native.ts`, which held a copy of the table)
  all read it. The duplicate table is removed.
- One CreateHTML algorithm row, parameterised by the method: `createHtml` in the new
  `src/ir/program/dynamic-string-html.ts`, next to `dynamic-string-repeat.ts` / `dynamic-string-concat.ts`.
  `stringMethod` runs RequireObjectCoercible first, as for every row. The row runs ToString(this), then ToString of
  the attribute value, escapes it with the new realm callable `js.object.string-escape-quote`, and joins the literal
  parts with the native concat.
- The `"` → `&quot;` escape body moves out of the legacy codegen into
  `src/runtime/wasmgc/values/string-html-escape-body.ts` (`buildHtmlQuoteEscape`). The legacy `__str_html_escape_quot`
  and the realm callable both run it over their flattened parameter. The legacy output is byte-identical (sha256 of a
  standalone compile of an HTML-method program is the same on base and branch).
- `toExponential` joins `NUMBER_DECIMAL_FORMAT_METHODS`. The exact formatter `js.object.number-format-exact` takes a
  `NUMBER_FORMAT_MODE` (0 fixed, 1 precision, 2 exponential) instead of a Boolean, and exponential mode forces
  scientific notation. `formatDigits` reads a per-method `FORMAT` row (the interval's lower end, the +1 that turns
  f fraction digits into f + 1 significant ones, whether the non-finite text comes before the range test, and what an
  absent argument means) instead of `significant` ternaries. The spec order of each method is
  kept: ToIntegerOrInfinity, then the non-finite text, then the RangeError (toFixed tests the range first).
- Refused by name: `toExponential()` without fractionDigits on a finite number, which needs ToString's shortest
  digits in exponential form. It is the run-time abort `Number.prototype.toExponential without fractionDigits`. A
  non-finite receiver still answers its text.

**Acceptance.**

- The annexB HTML family passes 82/82. toExponential gains every file except the two that call it without
  fractionDigits. There are no new failures in toFixed/toPrecision, and the ES5 sample shows 0 pass→not-pass.
- Node agreement: `tests/issue-8588-prepared-string-html-to-exponential.test.ts`.
- Code quality: one table and one parameterised row for the 13 methods, with no per-method code. The escape body
  exists once, shared by legacy and the realm. The Number change adds no fourth copy of the range or finiteness logic.

## Result

Census (`prepared-census.mts --harness real --jobs 1`), 2026-12-22, base `/home/user/wt-base` (main `6609241946`) vs
branch (main `0c28e608c4` + this change):

| family | files | base | branch |
| --- | ---: | ---: | ---: |
| annexB String.prototype HTML methods | 82 | 52 | 82 |
| Number.prototype.toExponential | 15 | 4 | 13 |
| Number.prototype.toFixed (guard) | 16 | 14 | 14 |
| Number.prototype.toPrecision (guard) | 17 | 17 | 17 |

There are 0 pass→not-pass among these 130 files. The two toExponential files left (`undefined-fractiondigits.js`,
`tointeger-fractiondigits.js`) hit the named abort. The next slice is exponential formatting of the Ryū shortest
digits.

ES5 guard: the 1,200-file sample `/home/user/lanes/s5.txt` on the branch, compared by `cmp.py` with
`/home/user/lanes/w15/s5-base.jsonl` (main `6609241946`): base 1,059 pass, branch 1,061 pass, 0 pass→not-pass.

### Program size: the gate on these names is narrowed

The 13 HTML names and `toExponential` are common as plain keys (`o.link`, `cfg.small`). A member read of a held
String.prototype name holds the String wrapper and every string rung (`callsStringMethods`, `source-plain-objects.ts`),
and a read of a Number format name holds the Number wrapper. For these 14 names only, `namesOwnKey` skips a key that
is a plain assignment target (`o.link = …`) or that the checker resolves to a property only the program declares
(`declaresMemberOf`, `source-dynamic-contracts.ts`: an object literal's or a class's own member; `any`, a string, or a
union with one resolves to no such property or to the lib's). The older names (`repeat`, `toFixed`, …) are unchanged,
so their programs stay byte-identical. `isPlainAssignmentTarget` moved from `dynamic-home-uses.ts` to
`shared/binding-writes.ts` so both callers share it.

Binary size, Prepared standalone with the runner options (`.tmp/fx/sz.mts`), 2026-12-22. Base is `0c28e608c4`.
"Before" is the branch at `95633211b6`:

| program | base | before | after |
| --- | ---: | ---: | ---: |
| `var o = {}; o.link = "u"; var out = o.link;` | 27,350 | 53,641 | 27,350 |
| `var cfg = { small: 1, big: 2, fixed: 3 }; …` | 46,530 | 57,064 | 46,530 |
| `var o = { toExponential: 1 }; String(o.toExponential)` | 44,238 | 54,674 | 44,238 |
| `var o = { sub: fn }; String(o.sub())` | 44,841 | 51,482 | 44,841 |
| `class A { big() {…} } String(new A().big())` | 47,306 | 50,177 | 47,306 |

The four "after" values match base byte for byte. Programs that call the methods on a string, or on an untyped value
(`function f(x) { return x.sub(); }`), are unchanged from "before" (same sha1).

Known limit: the checker keeps an object variable's declared type after a string is assigned to it
(`var o = { sub: fn }; o = "s"; o.sub()`). Such a read is then treated as the object's own member and hits the named
run-time abort `member read 'sub' of a string needs String.prototype's properties`. It is never a wrong answer, and
base refuses the program as well.
