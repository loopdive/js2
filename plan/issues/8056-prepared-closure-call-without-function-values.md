---
id: 8056
title: "Prepared: `js.closure.call` in a program that creates no function value"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bug
area: compiler
sprint: current
goal: ir-full-coverage
parent: 8046
related: [7354]
# 2026-12-16: three realm-callable rows (the table every realm callable is bound in) and four names in the catalog's
# held prototype-method lists; none can live elsewhere.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
  - src/runtime/contracts/native-realm-catalog.ts
---

# A callback call with no function-object support

## Problem (measured)

Measured 2026-12-16 on main `90928f3`, `benchmarks/suites` as type-stripped JS on standalone:

- `array/reverse` and `string/startsWith-endsWith` abort `run`.
- With the #8049 experiment, `mixed/text-search` aborts too.

The abort detail, as captured (cut at 140 characters by the probe):
`dynamic operation js.closure.call:N in a program that creates no function value has no Pre…`. The bodies call a
callback, or a method that takes one, but the program's preparation decided it creates no function values.

## Implementation Plan

**Full detail and reduced repro** (main `8705b0ba`, JS form, standalone, Prepared):

```js
export function run() { const a = [3, 1, 2]; a.reverse(); return a[0]; }
// run: type-resolution-unsupported: dynamic operation js.closure.call:0 in a program that creates no function value has no Prepared intrinsic
export function run() { const s = "hello"; return s.startsWith("he") ? 1 : 0; }
// ... js.closure.call:1 in a program that creates no function value ...
```

(`string/includes` reports `js.closure.call:2` once #8055 removes its earlier `.repeat` abort.)

**Where it comes from.** `dynamic-value-legalization.ts`, `case "call"`: a method call on a dynamic receiver first asks
`dynamicPrototypeMethodCall` for a realm rung by name; only where none exists does it need the dispatcher, and with
`program.objects.functions` false there is none, so the call is the run-time gap.

**Decision.** The "creates function values" answer is right: these programs create none. The callee is a built-in
the realm did not hold (`Array.prototype.reverse`, `String.prototype.startsWith` / `endsWith` / `includes`), so the
call site lowers without function objects as soon as the realm holds it: the same rung every held built-in already
uses (`pop`, `indexOf`, `slice`, …). No select-time refusal is added: a call whose callee is a held built-in now
compiles.

**Target structure.**

- Catalog (`native-realm-catalog.ts`): `includes`, `startsWith`, `endsWith` join `NATIVE_STRING_PROTOTYPE_ALGORITHMS`;
  `reverse` joins `NATIVE_ARRAY_PROTOTYPE_ALGORITHMS`.
- `string-method-algorithms.ts`: three native rows, in the existing row shape.
  - `includes` reuses `js.object.string-index-of` (answer `found`: the index is at least 0).
  - `startsWith` / `endsWith` use one new realm callable per anchor (`js.object.string-starts-with`, `-ends-with`,
    `(externref, externref, i32) -> i32`), both built by one parameterised body
    (`src/runtime/wasmgc/values/string-affix-body.ts`, `flatStringParams` like its siblings): clamp the position,
    check the search fits, compare code units. O(search length), no scan.
  - The rows' new needs are row flags, not new arms: `rejectsRegExp` (IsRegExp's TypeError before any argument
    converts) and the answer kinds `boolean` / `found`. `nativeRow`'s boxing moves into one `boxed` helper.
- `dynamic-regexp-test.ts`: `unlessIsRegExp`, next to `isRealmRegExp` / `unlessRegExpHeir`, which it reuses (a realm
  RegExp is the TypeError, an heir of RegExp.prototype the abort, and in a program that names a Symbol an object's own
  @@match the abort, as `split` does).
- `src/ir/program/dynamic-array-reverse.ts` (sibling of `dynamic-array-pop.ts`): §23.1.3.26 over any array-like, on
  the shared steps of `dynamic-array-like.ts` (`arrayLikeReceiver`, `lengthOfArrayLike`, `indexKey`, `setOrThrow`,
  `deleteOrThrow`) and `indexLoop`; registered in `ARRAY_ALGORITHMS`.
- `string-positions.ts`: `not`.

**Acceptance.** The two benchmarks no longer stop at `js.closure.call`; test262 `String.prototype.{startsWith,endsWith,
includes}` and `Array.prototype.reverse` (ES5) on the IR path do not regress; a reduced regression test agrees with
node. Code quality: rows in the existing shape, one parameterised affix body, no second IsRegExp.

## Result

Regression test: `tests/issue-8056-prepared-builtin-calls-without-function-values.test.ts` (5 programs checked against
node; fails 5/5 on base, passes 5/5 on the branch).

test262, IR path, standalone, local run 2026-12-16 on `8705b0ba` (93 files), no pass → non-pass:

| directory | base pass | branch pass |
| --- | --- | --- |
| `String/prototype/startsWith` (21) | 3 | 20 |
| `String/prototype/endsWith` (27) | 1 | 25 |
| `String/prototype/includes` (28) | 1 | 24 |
| `Array/prototype/reverse` (16) | 4 | 15 |

Remaining: the three `return-abrupt-from-searchstring-regexp-test.js` files hit the named @@match abort (the harness
names a Symbol), two `length.js` compile timeouts (10 s, a loaded box), and reverse's Proxy / resizable-buffer /
`get_if_present_with_delete` (an accessor deleting during the walk) cases.

Suite probe (`benchmarks/suites`, JS form, standalone), base vs branch: 3/24 → 4/24.

| benchmark | before | after |
| --- | --- | --- |
| string/startsWith-endsWith | `js.closure.call:1 in a program that creates no function value` | **PASS** |
| array/reverse | `js.closure.call:0 in a program that creates no function value` | `a dynamic value flows into number without a conversion (ReturnStatement)` (#8049) |

`check:prepared-bytes`: empty diff against base over the 805 proving programs. `mixed/text-search` was not measured
(it needs the #8049 experiment).
