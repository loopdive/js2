---
id: 7709
title: "Prepared path: `console` resolves to the standalone realm console object"
status: in-progress
sprint: current
created: 2026-12-03
updated: 2026-12-03
priority: high
horizon: s
feasibility: medium
task_type: feature
area: ir
goal: ir-full-coverage
related: [7684, 6671, 7354]
assignee: "ttraenkler/L7709"
---

# #7709 — Prepared path: `console` resolves to the standalone realm console object

## Problem

Measured 2026-12-03 on `origin/main` `63877b0e`, entry
`src/test262/test262-prepared-entry.ts` `compile` (`prepared-program-required`,
standalone, `allowJs`):

| Source | Result |
| --- | --- |
| `function w(o){ if (o.x && typeof console !== "undefined" && console.warn) console.warn("x"); return 1 } if (w({})!==1) throw 0;` (acorn `getOptions`, 3 sites) | abort body `identifier "console" is not in scope in w` |
| `typeof console`, `console.log("hi")`, `console.warn("hi")`, `console.warn` read | refusal, same text |

`classifyIdentifierRead` (`src/ir/identifier-read.ts`) returns `unresolved`:
`console` is a provided global (`GLOBAL_VALUE_NAMES`), so the absent-global
route does not apply, and the Prepared lane has no realm value for it.

The ordinary standalone pipeline answers `typeof console === "object"`
(measured, same date): since #6671 `console` is one identity-stable plain
object whose `log`/`warn`/`error`/`info`/`debug` write to the stdout sink and
whose other members are absent. Lead decision (2026-12-03): the Prepared path
gets that same value; answering `"undefined"` would split behaviour between
the two pipelines.

## Implementation Plan

Target structure: `console` becomes a realm intrinsic on the Prepared lane by
the route `Math` already takes (commit ff8cf518 is the template). No new
console implementation, no new arm in `tryLowerConsoleMethodCall`.

1. **Catalog** (`src/runtime/contracts/native-realm-catalog.ts`): a
   `CONSOLE_ID` object row whose properties reference one callable row per
   name in `CONSOLE_METHODS` (`src/shared/contracts/console-output.ts`, the
   list behind `IR_CONSOLE_METHODS`); callables `"native"`, variadic. Other
   members absent (`console.createTask` reads `undefined`, as in #6671).
2. **Family opt-in**: a `"console"` realm family
   (`program/builtin-prototype-keys.ts`, `program/native-realm-requirements.ts`),
   held when the source reads a pristine `console` (`source-plain-objects.ts`).
3. **One held-object hook instead of a Math special case**: replace
   `holdsMathObject` with `heldRealmObject(name)` over one
   `{ Math: MATH_ID, console: CONSOLE_ID }` table, used by `realmIntrinsicRead`
   (`identifier-read.ts`). `realmIntrinsicTypeof`
   (`function-object-lowering.ts`) answers `"object"` for any non-callable
   catalog row instead of testing `MATH_ID`. This removes the Math-only
   special case rather than adding a sibling.
4. **One algorithm for the five methods**
   (`program/builtin-method-algorithms.ts`): each argument through the
   builder's `stringOf` (ToString), joined by `" "`, plus `"\n"`, appended
   through the existing Prepared stdout contract
   (`IR_ASYNC_CONSOLE_LOG_STRING_FN`, `native-string-output-requirements.ts`).
   Dispatched by one identity rung over the five ids
   (`program/dynamic-prototype-methods.ts`). Direct calls
   `console.warn(x)` go through the member read and this rung, like an
   unfolded `Math.pow`.
5. Ensure the stdout requirement is seen for a sink call the algorithm emits.

Reuses: realm catalog / intrinsic route, the existing stdout sink contract,
the existing console method list, `stringOf`. Removes: the `MATH_ID`-only
checks in `realmIntrinsicRead` / `realmIntrinsicTypeof`.

Scope decisions (B1; B2 is a follow-up if needed):
- `warn`/`error` write to stdout, as #6671 does (the Prepared lane has one
  sink).
- Arguments are rendered by ToString: `console.log({})` prints
  `[object Object]`, not node's inspection format. Full formatting is B2.

Estimate (not measured): ~150–170 LOC `src`, ~60 LOC tests.

Code-quality acceptance: no second console object or sink; the five methods
share one algorithm and one rung; the held-object lookup is one table, not one
predicate per object; no file or function grows past its budget without a
grant here.

## Acceptance

- The acorn repro compiles and agrees with node (`agreesWithNode`).
- `typeof console === "object"`, `console.warn` truthy,
  `console.createTask === undefined`, `console.log("hi")` prints `hi`.
- A read of an undeclared, non-provided global still refuses or throws
  ReferenceError.
- `check:prepared-bytes` changes only where a program uses `console` or
  `Math`'s held-object path is renamed (no byte change expected for Math);
  ordinary/gc bytes unchanged (`byte-diff-corpus.mts --corpus sample`).

## Result (2026-12-03)

Implemented on the plan's route. Deviations from the plan, and why:

- **Five rungs, one algorithm** (plan: one rung over the five ids). A rung
  matches a method-call site by its single `name`, so each method has its own
  identity rung; all five run `consoleWrite`.
- **No call through a value.** Console methods are not value builtins
  (`VALUE_BUILTIN_NAMES`): the built-in caller hands its rungs a fixed
  three-argument window and no argument count, so `var f = console.log;
  f("x")` would print `x undefined undefined`. Such a call is refused
  (`js.closure.call`). Follow-up: give the caller's rungs the argument vector.
- **The held-object table** lives in `program/builtin-prototype-keys.ts`
  (`REALM_OBJECT_ROWS`: name, id, family, @@toStringTag, and the member a
  source must spell, Math's `pow`). It also drives `programObjects`,
  `HELD_FAMILIES`, `admittedKinds` and the object tag, which removes the four
  Math-only checks. `Object.prototype.toString.call(console)` is
  `[object console]`, as in node.
- **Step 5 lives in the presentation census**, not the backend: the native
  string output setup already selected the stdout sink, but
  `compiler/prepared-provider-census.ts` did not join the sink provider
  (`async.native.console-append`). It is now one of the string output
  features, demanded by a call of the sink (`irStdoutAppendDemand`, which shares
  `callsIntrinsic` with `irStringCompareDemand`).
- The catalog's Math and console rows share `plainObjectRows`.

Known gaps: node's console methods are enumerable and its console has more
members (`createTask`) and a non-root prototype; the realm's has neither.
Array arguments still end at the existing array ToPrimitive abort.

## Test Results

- `tests/issue-7709-prepared-console.test.ts` (new, 4 tests) pass.
- `tests/issue-3518-native-realm-requirements.test.ts`,
  `tests/issue-7666-math-prepared.test.ts`,
  `tests/issue-7354-r-provider-census.test.ts`,
  `tests/issue-7354-str2c-formatter-census.test.ts` pass.
- `tests/issue-3518-native-string-output-consumer.test.ts` "replays real
  output in a fresh frontend-free child" fails on base `1d50c7fd` too
  (unchanged by this change).
- `check:prepared-bytes`: identical to base. `byte-diff-corpus --corpus
  sample`: IDENTICAL (2226 binaries).
