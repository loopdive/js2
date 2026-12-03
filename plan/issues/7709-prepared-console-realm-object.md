---
id: 7709
title: "Prepared path: `console` resolves to the standalone realm console object"
status: done
sprint: current
created: 2026-12-03
updated: 2026-12-03
completed: 2026-12-03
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
   **Superseded 2026-12-03 (lead decision):** a member the realm does not
   model aborts at run time; see "Unmodelled members" below.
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

### Plan changes (2026-12-03, after two reviews)

- **Module.** The algorithm lives in its own `program/dynamic-console.ts`
  (not `builtin-method-algorithms.ts`), beside `dynamic-date.ts` and
  `dynamic-array-join.ts`. One per-argument path appends each argument's text
  to a line slot; the call's own arguments and the built-in caller's argument
  vector (`forEachArgument`, shared with `String.fromCharCode`) both feed it.
- **Rendering replaces the ToString scope decision above.** An argument prints
  as node prints a primitive: ToString of a string, boolean, `null`,
  `undefined` or number, except `-0`. What node prints otherwise is the
  run-time abort, never a ToString: an object or a function (node inspects
  it) and a first string argument holding a `util.format` directive (`%s %d
  %i %f %j %o %O %c %%`) followed by more arguments (node formats it); any
  other `%` prints as it is. Only the first of several arguments searches for
  a directive, and a constant first string without one searches nothing.
  Full formatting stays B2.
- **Calls through a value** (`var f = console.log`, `console.log.call(…)`)
  are served through the built-in caller.

## Acceptance

- The acorn repro compiles and agrees with node (`agreesWithNode`).
- `typeof console === "object"`, `console.warn` truthy,
  `console.log("hi")` prints `hi`. (2026-12-03: `console.createTask` and any
  other unmodelled member abort at run time instead of reading `undefined`.)
- A read of an undeclared, non-provided global still refuses or throws
  ReferenceError.
- `check:prepared-bytes` changes only where a program uses `console` or
  `Math`'s held-object path is renamed (no byte change expected for Math);
  ordinary/gc bytes unchanged (`byte-diff-corpus.mts --corpus sample`).

## Result (2026-12-03)

Implemented as planned, with the plan changes above. Further deviations:

- **Five rungs, one algorithm** (plan: one rung over the five ids). A rung
  matches a method-call site by its single `name`, so each method has its own
  identity rung. The rungs of every realm plain object come from
  `REALM_OBJECT_ROWS` (each object's methods, each with its algorithm by
  catalog id: `mathPow`, `consoleWrite`), as do their value names, which map
  a name to every object that has a method of it.
- **Unmodelled members abort (lead decision, 2026-12-03).** The console row
  is identity-only over its five methods, as Math's is over `pow`: the realm
  models those members only, and a read of any other key is the realm's
  unmodelled-member abort (`BUILTIN_IDENTITY_ONLY_FLAG`), never `undefined`.
  That covers members node has (`console.table`, `console.createTask`), keys
  node's console lacks too (`console.nosuch`: a host console's member set is
  the host's, so the realm cannot prove the miss and aborts), the inherited
  ones (`propertyIsEnumerable`, ToPrimitive's `toString`, so
  `String(console)` aborts like `String(Math)`), and a walk of its keys
  (`for-in`). As for Math, the program holds the console only where it reads
  `console` and names one of the modelled members (`typeof console` alone is
  still refused at compile time, as before this issue).
- **The console's own attributes.** Its methods are enumerable, writable and
  configurable, as in node (`PlainObject.enumerable`, carried to the kernel's
  descriptor word); Math's stay non-enumerable. Where a realm plain object is
  held, ToPrimitive of an object reaches the object tag; the console and Math
  abort before it, at their unmodelled `toString`.
- **The held-object table** is `REALM_OBJECT_ROWS` in
  `program/builtin-prototype-keys.ts`, read off the catalog rows: name, id
  (`intrinsicId(name)`, the catalog's own derivation), family, the row's
  methods and, for an identity-only row (Math), its modelled members. One rule
  for every row: the program holds the object where it reads it and, for an
  identity-only row, names a modelled member; a method name counts as a value
  only where the program holds its object (`var log` is no console method).
  The table drives `programObjects`, `HELD_FAMILIES`, `admittedKinds` and the
  object tag (a realm object's @@toStringTag is its name), which removes the
  Math-only checks.
- **Step 5 lives in the presentation census**, not the backend: the native
  string output setup already selected the stdout sink, but
  `compiler/prepared-provider-census.ts` did not join its provider. It is now
  one of the features the native string setup implements
  (`STRING_SETUP_FEATURES`; `NATIVE_STDOUT_APPEND_FEATURE`, one constant for
  every site), demanded as output (`demandedOutputFeatures`) by a call of the sink
  (`irStdoutAppendDemand`, which shares `callsIntrinsic` with
  `irStringCompareDemand`).
- The catalog describes Math and the console as `PlainObject`s; their rows
  (`plainObjectRows`) and their `NATIVE_VALUE_INTRINSICS` entries
  (`plainObjectIds`) come from that one description. The console's entries are
  appended (the list is positional); Math's keep their positions.
- `program/slot-instrs.ts` holds the instructions the legalized built-ins
  write over the function's slots: f64 constants and slot access,
  `countedLoop`, and a string accumulated in a carrier slot (`emptyText`,
  `appendText`). The argument-vector helpers (`closureCall`, `argumentCount`,
  `argumentOf`, `forEachArgument` over `countedLoop`) sit beside
  `CALL_ARGUMENTS` in `dynamic-function-methods.ts`. `Array.prototype.join`,
  `String.fromCharCode`, `Date.UTC`, the Array constructors,
  `Function.prototype` methods and the console use them. The "separator before
  every element but the first" step is not shared: join tests `index > 0`, the
  console tests `index == 0` because it also needs that answer for the format
  check.

Known gaps: node's console has more members (`createTask`, which abort) and
a non-root prototype; `call` passes at most three arguments (the
existing `CALL_ARGUMENTS` abort).

## Test Results

- `tests/issue-7709-prepared-console.test.ts` (14 tests, output compared with
  real node, stdout and stderr in order) pass.
- `tests/issue-3518-native-realm-requirements.test.ts`,
  `tests/issue-3518-prepared-native-main-lowering.test.ts`,
  `tests/issue-7666-math-prepared.test.ts`,
  `tests/issue-7354-r-provider-census.test.ts`,
  `tests/issue-7354-str2c-formatter-census.test.ts` pass.
- `tests/issue-3518-native-string-output-consumer.test.ts` "replays real
  output in a fresh frontend-free child" fails on base too (unchanged).
- `check:prepared-bytes`: identical to main `bf8a71fe`. `byte-diff-corpus
  --corpus sample`: IDENTICAL.
