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
    converts) and the answer kinds `boolean` / `found`. `nativeRow`'s boxing is one `unboxed` helper that makes the
    box operand in the positions buffer and names the box intrinsic; `found` is `-1 < index` (`p.below`).
  - The affix body uses the runtime idioms (`emit-idioms.ts`: `localGet`/`localSet`/`localTee`, `counterLoopInstrs`)
    and the `NATIVE_STR_FIELD_*` indices; its clamp to `[0, len]` is `clampToLength`, shared with
    `string-substring-body.ts` (byte-identical there).
- `dynamic-regexp-test.ts`: `unlessIsRegExp`, next to `unlessRegExpHeir`. It tests `namesSymbol` first (any object
  may hold its own @@match, which IsRegExp reads first: the abort, as `regexpReplace` does outside its family gate),
  then the RegExp family, then the realm brand through `byRegExpBrand` (realm RegExp → TypeError, other object →
  `unlessRegExpHeir`, else the string search). `byRegExpBrand` is `split`'s former inline brand dispatch, which
  `regExpSplit` now calls (byte-identical); the file's private `regexpTypeError` copy of `typeErrorAnswer` is removed.
- `src/ir/program/dynamic-array-reverse.ts` (sibling of `dynamic-array-pop.ts`): §23.1.3.26 over any array-like, on
  the shared steps of `dynamic-array-like.ts` (`arrayLikeReceiver`, `lengthOfArrayLike`, `indexKey`, `setOrThrow`,
  `deleteOrThrow`, and the new `presentElement`: HasProperty, then Get and a continuation where present) and
  `indexLoop`; `length − 1` is made once, outside the per-pair body. A String object of length ≥ 2 is
  `stringMutation`'s TypeError (its first Set fails on a non-writable character), a shorter one is answered as is.
  `presentElement` also replaces `dynamic-array-concat.ts`'s inline copy (byte-identical); `dynamic-array-callback.ts`
  (split across its `Visitor`) and `dynamic-array-index-of.ts` (a Boolean-valued branch) have other shapes and stay.

**Acceptance.** The two benchmarks no longer stop at `js.closure.call`; test262 `String.prototype.{startsWith,endsWith,
includes}` and `Array.prototype.reverse` (ES5) on the IR path do not regress; a reduced regression test agrees with
node. Code quality: rows in the existing shape, one parameterised affix body, no second IsRegExp, no second
HasProperty-then-Get.

## Result

Regression test: `tests/issue-8056-prepared-builtin-calls-without-function-values.test.ts` (6 programs checked against
node, and one abort check: an object argument in a program that names Symbol). The original 5 programs fail on main
`8705b0ba`. The review added the String-receiver `reverse` program and the abort check; the abort check also passes
before the fix, because a program that spells `match` holds the RegExp family (`source-plain-objects.ts`), so the old
family-first order could not reach the string search with an own @@match: it guards the spec order, not a reproduced
wrong answer.

test262, IR path, standalone, local run 2026-12-16 (93 files, branch head after the review fixes merged with main
`0af7bfaa`), against the branch before the fixes (`54d8cb82`): no pass → non-pass; one compile_error → fail
(`reverse/length-exceeding-integer-limit-with-proxy.js`).

| directory | main `8705b0ba` pass | branch pass |
| --- | --- | --- |
| `String/prototype/startsWith` (21) | 3 | 20 |
| `String/prototype/endsWith` (27) | 1 | 26 |
| `String/prototype/includes` (27) | 1 | 25 |
| `Array/prototype/reverse` (18) | 4 | 15 |

Remaining: the three `return-abrupt-from-searchstring-regexp-test.js` files hit the named @@match abort (the harness
names a Symbol); `includes/String.prototype.includes_lengthProp.js` is refused at compile (`.includes on string is not
in slice 2`); reverse's `resizable-buffer.js` (compile), `length-exceeding-integer-limit-with-proxy.js` and
`get_if_present_with_delete.js` (aborts).

Suite probe (`benchmarks/suites`, JS form, standalone), 2026-12-16, main `0af7bfaa` vs branch: 15/24 → 19/24
(`array/reverse`, `mixed/text-search`, `string/includes`, `string/startsWith-endsWith`, each from
`js.closure.call:N in a program that creates no function value` to PASS).

`check:prepared-bytes`: empty diff against main `0af7bfaa` over the proving programs (the concat, split, substring
and RegExp refactors are byte-identical).
