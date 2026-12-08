---
id: 7732
title: "Prepared path: a bigint kind on the dynamic value and the realm BigInt global (BigInt on the Prepared path, part 2)"
status: done
sprint: current
created: 2026-12-03
updated: 2026-12-03
completed: 2026-12-03
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir, runtime, compiler
goal: ir-full-coverage
depends_on: [7731]
related: [7684, 7697, 7525, 7526, 7731]
---

# Prepared path: a bigint kind on the dynamic value, and the realm `BigInt` global

This is part 2 of the split the project lead decided on 2026-12-03. Part 1 is #7731, which moves the exact BigInt
parse and format builders into the runtime. This PR is stacked on #7731's branch and goes to the queue only after
#7731 lands.

## Problem

Acorn 8.16 does these BigInt operations:

```js
function stringToBigInt(str) {
  if (typeof BigInt !== "function") return null;
  return BigInt(str.replace(/_/g, ""));   // str: "123", "0xff", "0o7", "0b11"
}
// token value → node.value; then in parseLiteral:
node.bigint = node.value != null ? node.value.toString() : node.raw.slice(0, -1).replace(/_/g, "");
// and, for a `{ 1n: x }` key, checkPropClash: String(key.value)
```

On the Prepared path today the realm has no `BigInt` (#7697 Part B, `builtin-global-binding.ts` `UNPROVIDED_GLOBAL`).
That produces two failures:

1. `0xffn` gets `bigint: "0xff"`; node gives `"255"` (driver check 2217, corpus/literals.js).
2. On full acorn the absence guard does not apply. Acorn's computed-key writes (`keywords[name] = …`) defeat
   `sourceMayWriteUnspelledMember`, so `stringToBigInt` becomes an abort body and every BigInt literal traps. The
   integration lane reproduced this on main `bd05368b`:
   - `function s2b(str){ if (typeof BigInt !== "function") { return null } return BigInt(str) } if (s2b("12") !== null) throw new Error("bad");`
     compiles.
   - The same program plus `var keywords = {}; function kw(name){ keywords[name] = 1 } kw("x");` aborts with
     `identifier "BigInt" is not in scope in s2b`.
   - The same program plus `var o = {}; var k = "a"; o[k] = 1;` also aborts.

## Measurements (main `bd05368b` + #7731, code-traced 2026-12-03)

- **No bigint kind.** The Prepared dynamic value has seven kinds (`src/ir/program/dynamic-value-kinds.ts`:
  number, boolean, string, undefined, null, function, object). `intoCarrier` refuses a box of any other value.
- **What a BigInt carrier would do in that value today:**
  - `typeof` answers "object".
  - `.toString()` hits the kernel get with status 3, an unnamed `unreachable`.
  - `===` compares identity (`__js_strict_eq` is built without its BigInt arm, `native-dynamic-values.ts:266`).
  - ToBoolean treats `0n` as truthy.
- **What the realm already has.** It reserves the narrow+wide carrier, `__typeof_bigint` and exact carrier
  equality (`native-bigint.ts`, reserved unconditionally at `native-realm.ts:465`). #7731 adds the exact
  `StringToBigInt` rescan and the radix formatters as runtime builders.

## Implementation Plan

Target structure: one new kind row in every per-kind table, beside its siblings, and one realm global in the
catalog, following the `Math` / `Math.pow` precedent (ff8cf518) and the `parseInt` direct-call precedent (#7697).
No new mechanism duplicates an existing one.

### A. The `bigint` carrier kind (`src/ir/program/dynamic-value-kinds.ts`)

Each table gets a `bigint` row:

| Table | Row | Why |
|---|---|---|
| `TYPEOF_NAME` | `"bigint"` | |
| `KIND_TEST` | `"js.value.is_bigint"` | New intrinsic, backend `__typeof_bigint`, which is already reserved. |
| `TO_STRING_ARM` | new arm `"bigint-format"` | Exact radix-10 format of a narrow or wide carrier. |
| `ADD_ROLE` | new role `"abort"` | BigInt `+` is not implemented; a named run-time abort (#7526). |
| `IS_OBJECT` | `false` | |
| `TO_NUMBER_ARM` | `"type-error"` | §7.1.4: ToNumber of a BigInt throws a TypeError. It reuses the realm TypeError the member arm throws. |
| `OBJECT_TAG` | `"BigInt"` | |
| `MEMBER_ACCESS_ARM` | `"primitive"` | Reads through the realm's `%BigInt.prototype%`; see C. |

- **Admission.** `admittedKinds` admits `bigint` only when the program holds the `bigint` realm family, i.e. it
  names `BigInt`. Every other program keeps today's kind set, chains and bytes.
- **`carrierKindOf`.** It answers `bigint` for the result of the `BigInt(…)` call (D).
- **Equality.**
  - Strict equality: `__js_strict_eq` is built with the existing BigInt arm (`bigint: {kind: "carrier", equalIdx}`)
    when the kind is admitted.
  - Loose equality: bigint against bigint uses the same carrier equality; against null or undefined it is
    false via the existing nullish test. Against a number, string or boolean it is a named abort (§7.2.14 steps
    6-13 are not implemented).
- **ToBoolean.** A new bigint arm: a narrow carrier is falsy iff its i64 is 0; a wide one is always truthy,
  because the canonical wide form is never zero. The existing low-i64 arm of `buildToBooleanBody` is not reused
  for wide values: it is wrong for them.
- **Everything else is a named abort.** Relational operators, arithmetic, unary `-`/`~`, `++`, ToPrimitive with a
  hint and ToPropertyKey of a BigInt each abort at their site with a reason that names BigInt
  (`js.value.unsupported_at`), never an unnamed trap. Build-time refusal of checker-typed BigInt operands
  (`bigint-operand-refusal.ts`) is unchanged.

### B. The exact formatter in the realm

- A realm row `js.bigint.to-string` (signature: carrier and radix in, native string out).
- It is filled by #7731's `buildWideBigIntToStringRadixBody` and `buildI64ToStringRadixBody` behind one
  narrow/wide dispatch body in `src/runtime/wasmgc/values/`.
- It is reserved only when used, like `parse-int` in `native-source-objects.ts`.

### C. `%BigInt.prototype%` and `toString`

- A catalog row for `%BigInt.prototype%` in `native-realm-catalog.ts`, in the shape of the Number wrapper's
  prototype. Its members are `toString(radix)` and `valueOf`; `toLocaleString` is a named abort.
- `bigint` is added to `WRAPPER_OF_PRIMITIVE`, so a primitive receiver reads through it, plus a rung in
  `conversionMethods` (thisBigIntValue, §21.2.3).
- A radix outside 2..36 throws the realm RangeError, like Number.prototype.toString.
- `Object(1n)`, `new BigInt`, and BigInt wrapper objects are named aborts. No program obtains one except through
  them.

### D. The realm `BigInt` global and `BigInt(x)`

1. Remove `UNPROVIDED_GLOBAL` from `src/ir/builtin-global-binding.ts`, and add a `BigInt` catalog row: a
   callable built-in, `typeof` "function", in the `bigint` realm family. `typeof BigInt` then classifies as a realm
   intrinsic, and the computed-write guard no longer matters for `BigInt`.
2. A direct call `BigInt(v)` lowers like `parseInt` (`realm-static-call.ts`, `lowerRealmParseCall`'s sibling), by
   §21.2.1.1 with `ToPrimitive(v, number)`:
   - a string becomes a new runtime row `js.bigint.from-string`. It calls #7731's validation and rescan and
     returns the canonical exact carrier, or null for an invalid string, in which case the IR throws the realm
     SyntaxError;
   - a number becomes NumberToBigInt: an integral number in i64 range becomes a narrow carrier; a non-integral
     number, NaN or ±Infinity throws a RangeError; an integral value outside i64 is a named abort;
   - a boolean gives 0n or 1n;
   - a bigint is returned as itself;
   - undefined or null throws a TypeError;
   - an object is a named abort (ToPrimitive of an object for BigInt is not wired).
   - The argument conversion goes in one module beside `lowerRealmParseCall`, with the same helper shape.
3. `new BigInt(…)` throws a TypeError. `BigInt` read as a value is the realm function object; calling it through
   the value dispatcher is a named abort. BigInt statics (`asIntN`, `asUintN`) are named aborts.
4. `program-source-units.ts` `converts(call)`: an `any` argument may flow into `BigInt(…)`, as into `parseInt`.

### Where the code changed the plan (2026-12-03, implementation)

These are the places where the code showed a cleaner reuse than the plan, or showed a detail of the plan to be wrong:

1. **`BigInt(x)` is the realm constructor's call. It has no parse-style plan.**
   - The plan (D.2) had `BigInt(v)` lower beside `lowerRealmParseCall`, as a new source plan. The code already
     has a route for a realm constructor called through its value: the Error constructors (`TypeError(m)`) and
     Date / Array use it.
   - `BigInt` joins `REALM_CONSTRUCTORS` as the one-member family `bigint`. `identifier-read.ts` then reads it as
     the realm's `%BigInt%`, and `lowerPreparedValueCallee` calls it.
   - The legalization's `realmConstruction` gets one more `case`: `dynamicBigIntConstruction` in the new
     `src/ir/program/dynamic-bigint.ts`, a sibling of `dynamic-date.ts`. It covers the call and `new BigInt` (the
     TypeError).
   - A call through a value that may be `BigInt` (`var f = id(BigInt); f(s)`) is one more held built-in rung
     (`heldBuiltinRungs`, named `BigInt`, thisless), so the built-in caller answers it with the same `bigintOf`;
     `new f(s)` is IsConstructor's TypeError, as for every held non-constructor. (Review of e72e427b: before this
     rung the call reached the dispatcher's unnamed trap.)
   - The flow rule is one family name in `realmBuiltinOperand`.
   - Neither `from-ast.ts` nor the resolver nor `prepare-number-conversion.ts` changes.
2. **The contracts are named `js.object.bigint-from-string`, `js.object.bigint-from-number` and
   `js.object.bigint-to-string`.** Every realm-served contract lives in the one `js.object.*` table
   (`js.object.parse-int` included). The format takes an f64 radix, so a radix known only at run time needs no
   conversion in the IR.
   - The number path is one row, `bigint-from-number`. The IR has no i64 value to box.
3. **`TO_NUMBER_ARM` for bigint is `"abort"`, not `"type-error"`.**
   - `dyn.to_number` also serves the ToNumeric sites: unary `-`, `*`, the relational operators, and `==`
     against a number. At those sites a BigInt computes, so a TypeError there would be a wrong answer.
   - The run-time abort names the reason (`BIGINT_ABORT.toNumber`). That is also what acceptance asks for `+b`.
4. **`bigint` is not added to `WRAPPER_OF_PRIMITIVE`.**
   - That table is typed by `NativeWrapperConstructor`, and it makes wrapper objects (`Object(v)`,
     `create-wrapper`). A BigInt has no wrapper object on this path.
   - Instead, a one-row `FAMILY_PROTOTYPE_OF_PRIMITIVE` (`bigint: %BigInt.prototype%`) feeds `heldPrototype`.
   - `Object(1n)` is a named abort in `dynamicObjectConstruction`.
   - The `toString` / `valueOf` rung is one more entry in `conversionMethods`.
5. **`%BigInt%`, `%BigInt.prototype%` and its native `toString` / `valueOf` are appended to
   `NATIVE_VALUE_INTRINSICS`.** No existing selector moves.
   - `toLocaleString` and the statics `asIntN` / `asUintN` are `unavailable` rows. A read of a static refuses by
     name at its site (`identityOnlyKeyRefusal`). A call of `toLocaleString` reaches the dispatcher's built-in
     arm.
   - `@@toStringTag` is a symbol key the catalog cannot express. The object tag answers it the way it answers
     Math's: `Object.prototype.toString` of %BigInt.prototype% (by identity) is "[object BigInt]".
6. **SyntaxError.**
   - The legalization raises it through `realmErrorOf` (`dynamic-realm-calls.ts`, the one place it raises an error),
     whose contract is now also an Error constructor: `js.object.create-error` with its selector.
   - The BigInt family lists `%SyntaxError%` under `throws`, the mechanism Array uses for RangeError. The
     constructor is held exactly where the Error family is.
   - RangeError and TypeError are the existing `create-range-error` / `create-type-error` contracts.
7. **Backend arms.**
   - `typeof v === "bigint"` is the realm contract `js.object.is-bigint`, which binds the realm's own
     `__typeof_bigint` (`KIND_TEST` takes a realm contract beside an intrinsic). No second test function exists.
   - `__js_strict_eq`'s BigInt arm and ToBoolean's BigInt arms are selected only when the realm holds
     `%BigInt%`. ToBoolean's wide arm is a new optional `wideBigIntTypeIdx` on `buildToBooleanBody`; legacy does
     not set it.
   - The realm's carrier pack is handed to the dynamic-value fill, as the closure root already is.
   - Loose equality of two BigInts is strict equality: one more `choose` in `looseEquality`.
8. **Own helpers in `native-source-objects.ts`.**
   - A row can declare its own helper functions (`own`). The two formatters `bigint-to-string` dispatches to use
     this.
   - Date.UTC's ad hoc `daysFromCivil` parameter moved onto the same mechanism, with the same reservation key and
     position.
9. **The #7697 absent-name exception is removed whole**: `UNPROVIDED_GLOBAL` and the `converts` arm for a call of
   an absent name. The code is back to its pre-#7697 form.
10. **Radix.** BigInt.prototype.toString classifies its radix with Number.prototype.toString's own helper
    (`radixToString`, `number-to-string-radix.ts`), parameterised by the formatter.
11. **What a program that names BigInt pays elsewhere (integration lane's regression on full acorn).** See "Cost"
    under Result.
    - A BigInt reads a key through %BigInt.prototype% only where the program reads `BigInt.prototype`
      (`ProgramObjects.bigintPrototype`), as a primitive reads through its wrapper's only where the program can
      obtain it. Otherwise `toString` / `valueOf` answer the realm's methods by identity, any other key is
      inherited as for a number, and a key BigInt.prototype owns that the realm lacks is the named refusal.
    - The aborts every site of one operation takes alike (a BigInt's ToNumber / ToNumeric, its numeric `+`) share one
      site per program (`AbortBodies.site(…, shared)`).
    - OrdinaryToPrimitive's built-in method tests never test their receiver, the object being converted, for a
      BigInt (`ConversionCall.notThis`).

### Not in scope

- BigInt literals `1n` in source: they keep their refusal, unchanged.
- BigInt arithmetic, comparison and mixed-type `==` (#7526).
- The ordinary pipeline.
- The computed-write over-approximation for other names: a follow-up issue, linked from here if measured.

### Reuses and removes

- **Reuses:**
  - #7731's builders;
  - the realm's reserved carrier, `isBigInt` and carrier equality;
  - the `parseInt` direct-call path;
  - the wrapper-prototype member route;
  - the realm error throws;
  - `js.value.unsupported_at`.
- **Removes:** the `UNPROVIDED_GLOBAL` special case and the #7697 BigInt-absent tests' expectations. Those tests
  are rewritten to the new behaviour and listed in the PR.

## Acceptance criteria

1. **Behaviour.** `tests/issue-7732-prepared-bigint.test.ts` uses `agreesWithNode` and `abortsAtRunTime` from
   `tests/helpers/prepared-node-agreement.ts`, with dynamic operands.
   - **The acorn shapes:** `stringToBigInt` for "123", "0xff", "0o17", "0b11", and a 30-digit decimal past 2^64;
     `v != null ? v.toString() : raw`; `String(v)`; `typeof BigInt`; `typeof v`.
   - **The integration lane's three repros,** with the computed writes: they compile and agree with node.
   - **Exactness:** `BigInt("0x" + "f".repeat(40)).toString()` and `.toString(16)`, `.toString(2)`,
     `BigInt("-123")`, `BigInt(" 12 ")`.
   - **`===` and `!==`** between equal BigInts made separately, and against `"255"` and `255`.
   - **ToBoolean:** `!!BigInt("0")` and a wide value.
   - **Errors:** `BigInt("12abc")` → SyntaxError; `BigInt(1.5)` → RangeError; `BigInt(undefined)` → TypeError;
     `new BigInt(1)` → TypeError; `.toString(1)` → RangeError. Each is caught and its name compared.
   - **Named aborts** (`abortsAtRunTime`): `b + 1`, `b < c`, `b == 1`, `+b`.
   - **Acorn level:** the vm measurement (acorn's Script form with a `BigInt`) agrees on all 4,798 checks. The
     compiled acorn run is re-measured by the integration lane on its stack.
2. **Bytes.**
   - `npm run -s check:prepared-bytes` is identical to base, except rows whose source names `BigInt`; each such
     row is listed in the PR.
   - Ordinary and gc bytes are unchanged: `npx tsx scripts/byte-diff-corpus.mts --corpus sample` against a base
     checkout.
3. **Code quality.**
   - Each table gets one row and no new branch where a row will do.
   - The new lowering sits beside `lowerRealmParseCall` in its shape.
   - `from-ast.ts` grows by the dispatch only.
   - No exact parser or formatter is written a second time.
   - Any budget grant is justified here, dated.
   - The adversarial review verdict is recorded in the PR.
4. **Existing tests.** `tests/issue-7697-prepared-parse-number.test.ts` and the dynamic-value suites pass. An
   expectation changes only where BigInt now exists; each such change is listed in the PR.

## Result

Implemented on 2026-12-03 on top of 2cb2fdb6 (#7731 f2d34c91 merged into the plan commit). The branch then merged
#7731's rework (62500cc0, then eee122cb) and main ecfa2adb. The realm's string-to-carrier row validates with
`buildStringToBigIntBody`, whose flat-string slot it hands on, and ends in `buildExactBigIntFromStringBody` in the
dedicated `bigint-from-string` function. That is one flatten. Deviations from the plan: "Where the code
changed the plan" above.

### Structure

| Layer | Change |
| --- | --- |
| Kinds (`dynamic-value-kinds.ts`) | One `bigint` row per table. The bigint kind is admitted only where the program holds the `bigint` family. |
| Legalization (`dynamic-bigint.ts`, new) | `BigInt(v)` / `new BigInt(v)` by the operand's kind; thisBigIntValue's `toString(radix)` / `valueOf`; a BigInt's ToString; the abort reasons (`BIGINT_ABORT`). |
| Chains, comparisons | ToString's `bigint-format` arm. ToNumber's `abort` arm. `+`'s `abort` role (`roleTests` folds the concat test and the abort test into one helper). Loose equality of two BigInts. |
| Member access, conversions | A BigInt reads through %BigInt.prototype% where the program reads `BigInt.prototype`; otherwise `toString` / `valueOf` answer by identity (`primitivePrototypeMethod`). `BigInt.prototype` is a held family prototype. The `conversionMethods` rung, and a held built-in rung for `BigInt` called through a value. The object tag of %BigInt.prototype%. `Object(1n)` is a named abort. |
| Catalog, realm requirements | `bigintRows()` in `dateRows`' shape, appended to `NATIVE_VALUE_INTRINSICS`. One `HELD_FAMILIES` row, with `throws: ["%SyntaxError%"]`. |
| Front end | `BigInt` joins `REALM_CONSTRUCTORS`; `realmBuiltinOperand` gets one family name. `UNPROVIDED_GLOBAL` and the #7697 `converts` arm are removed. `from-ast.ts` does not change. |
| Contracts | `js.object.is-bigint`, `js.object.bigint-from-string`, `-from-number` and `-to-string` (realm rows). |
| Backend | `js.object.is-bigint` binds the realm's `__typeof_bigint`. `__js_strict_eq`'s and `__is_truthy`'s BigInt arms (the wide arm is new and optional in `buildToBooleanBody`). Three source-object rows over `bigint-realm-bodies.ts` (new). Generic per-row `own` helpers, which absorb Date.UTC's `daysFromCivil`. |

### Measurements

| Check | Result |
| --- | --- |
| `npm run -s check:prepared-bytes` (804 rows) | Base 2cb2fdb6 (a file copy of `src/`) against b94692c6: identical. Final head against e72e427b (whose 804 rows the review confirmed identical to base): identical. No row names `BigInt`, so no row is listed. |
| `byte-diff-corpus.mts --corpus sample` | Base is a file copy of `src/` at 2cb2fdb6; head is b94692c6; test262 input is a shallow clone of tc39/test262 HEAD in `.tmp/input`. Verdict IDENTICAL: 2,744 compiles; default 2,208 compiled and 510 failed on both; wasi 14 and 12; 0 differ, 0 crash, 0 order-dependent. Final head against e72e427b: IDENTICAL, 0 differ of 2,744 (2,222 identical binaries, 522 compile errors equal on both). |
| Acorn vm (`.tmp/acorn-bigint-vm.mjs`: acorn 8.16.0 Script form plus the driver over `BASE_INPUTS` and `corpusInputs()`) | Without `BigInt`: 1 of 4,798 checks differ (2217, `corpus/literals.js ast.body[1].declarations[0].init.bigint`). With `BigInt`: 0 of 4,798. |

### Cost in a program that names BigInt

The integration lane measured full acorn plus the M1 driver: no-BigInt baseline 260 s, 3.64 MB, 9,174 abort sites;
b94692c6 590 s, 4.78 MB, 15,724 sites. Full acorn does not finish within 45 minutes on this box, so the proxy is
`.tmp/acorn-proxy.mjs 120`: the peeled Script form's first 120 top-level statements (1,370 lines), plus acorn's
`stringToBigInt` and one call of it. "Without" renames `BigInt` away; each row is one compile, so times are ±10 %.

| Tree | Time | Binary | Abort sites |
| --- | --- | --- | --- |
| e72e427b, without BigInt | 62.8 s | 819,411 B | 1,640 |
| e72e427b, with BigInt | 87.5 s | 1,016,170 B | 2,817 |
| final head, with BigInt | 92.8 s | 1,001,895 B | 1,795 |
| experiment, not committed: OrdinaryToPrimitive's receiver narrowed to its object kind for every program, with BigInt | 73.8 s | 888,708 B | 1,031 |
| the same experiment, without BigInt | 60.1 s | 763,346 B | 876 |

- Abort sites: the extra sites are down from +1,177 to +155. Most of the remaining 155 are the member write to a
  BigInt whose chain (the root) holds the key, which numbers, strings and Booleans take at each site as well.
- Binary and time: still about +22 % and +40 % over the program without BigInt. A breakdown of the BigInt kind
  tests (instrumented copy, before the receiver narrowing) shows where the cost sits:
  - about 73 % sit inside OrdinaryToPrimitive, which is inlined at every ToNumber, ToString and `+` of a value that
    may be an object. Of these, about 2,500 test whether a conversion method answered a primitive, where a BigInt
    is a legitimate answer. About 1,700 tested the receiver; those are now gone.
  - about 17 % are member reads and writes;
  - about 4 % are ToNumber.
- Two designs would close most of the gap. Each needs a lead decision, so neither is in this commit:
  1. **Narrow OrdinaryToPrimitive's receiver to its own kind for every program** (the experiment rows). With
     BigInt this comes to 889 KB, 8 % over the no-BigInt program as it is today (819 KB). It changes, and shrinks,
     every program's Prepared bytes, which breaks this issue's "programs without BigInt are byte-identical"
     criterion, so it belongs in its own PR.
  2. **Fold the BigInt into the object arm and stop testing for it**, with the realm kernel's unknown-carrier
     trap made a named, shared site. That trap is status 3 in the lookup, plus the `has-brand` cast and the
     adapters' `unreachable`. It needs the site id threaded into the kernel, and it removes only the member-access
     and ToNumber share (about 20 %). It cannot remove the OrdinaryToPrimitive tests, where a BigInt is a correct
     answer.

### Tests

- `tests/issue-7732-prepared-bigint.test.ts` (new): 10 tests pass.
  - The acorn shapes.
  - The integration lane's three repros.
  - Exactness past 2^64, in radix 10, 16, 2 and 36.
  - `===` / `!==` / `==`, ToBoolean and the object tag.
  - SyntaxError, RangeError and TypeError, caught by name; `BigInt(-2^63)`.
  - `BigInt` called and constructed through a value; `Object.prototype.toString` of `BigInt.prototype`.
  - Named aborts at `b + 1`, `b < c`, `b == 1` and `+b` (`abortsAtRunTime` with the reason).
- `tests/issue-7697-prepared-parse-number.test.ts`: 11 tests pass. These expectations changed, because BigInt now exists:
  - `typeof BigInt` is "function", not "undefined". The guard `typeof BigInt !== "undefined" ? BigInt(s) : null` answers `12`, not `null`.
  - `BigInt(s)` and `var b = BigInt` now answer the BigInt and `typeof b === "function"`. Before, they threw `ReferenceError: BigInt is not defined`.
  - The `if` and `&&` guards take their BigInt arm, not `null` / `false`.
  - A store of `BigInt` on Object.prototype, directly, through an alias or by `defineProperty`: `typeof BigInt` answers node's "function". Before, it refused (`identifier "BigInt" is not in scope`). The global object's own `BigInt` shadows the key.
  - Unchanged: a nested `function BigInt` is the program's own; a script's top-level `function BigInt` keeps its refusal.
- `tests/issue-3518-native-realm-requirements.test.ts`: the native catalog list gains `%BigInt%`, `%BigInt.prototype.toString%` and `%BigInt.prototype.valueOf%`.
- `tests/issue-7354-d1-dynamic-carrier.test.ts`: the dynamic-value selection gains `isBigInt` and `bigInts`.
- The other dynamic-value and realm suites were run. Every failure in them fails identically on the base file copy, so none comes from this change:
  - 3518 builtin-request literal authentication and 3518 object-realm declarations: 33 failures, `missing literal "toLocaleString"`.
  - 7354 Str2-c: 1 failure.
  - 7350 B3e: 16 failures (an abort-text mismatch, and rows that need the test262 harness).
  - 7354 M refusals: 2 failures (G45 `in`, G45 for-in).
  - 7574 and 7580: these need `test262/harness` in the checkout.
  - These suites pass: 7354 D1, G1 spelled names, Ty, T, 7561 wrappers, M member access, O4, F1 to-primitive, G1 refusals and aborts, 7666, 7352, M2, O3, X, 3518 bigint bodies, booleans, own-property execution, and the same-value NaN payload.

### Gates

Run on b928ad9a, after merging #7731 eee122cb and main ecfa2adb. The main merge had one conflict, in
`native-string-values.ts`, an import-only union.

- These pass: loc and func (merge-base, and `LOC_GATE_BASE=ecfa2adb`), coercion, oracle-ratchet, dead-exports,
  the compiler-boundaries inventory (`inventoryValid: true`, 0 errors), typecheck, lint and `check:ir-fallbacks`.
- The commit hook ran the 15 root test files the merge changed, and all pass.
- No budget grant is needed.

### Adversarial review of e72e427b

All ten findings are fixed in 5e3195f7:

| # | Finding | Fix |
| --- | --- | --- |
| 1 | `Object.prototype.toString.call(BigInt.prototype)` answered "[object Object]" | an object-tag row answers "[object BigInt]" by identity, as for Math |
| 2 | `BigInt` called through a value hit the dispatcher's unnamed trap | a held built-in rung for `BigInt` answers it; `new f(1)` is IsConstructor's TypeError |
| 3 | `__js_is_bigint` duplicated `__typeof_bigint` | `typeof` is the realm contract `js.object.is-bigint`, which binds `__typeof_bigint` |
| 4 | the SyntaxError was raised ad hoc | `realmErrorOf` takes an Error constructor (`syntaxErrorOf`) |
| 5 | the radix classification was duplicated | one `radixToString`, parameterised by the formatter |
| 6 | the message helper was duplicated | one `framed` builder in the chains, used by both sites |
| 7 | `BigInt(-2^63)` aborted | the narrow range is [-2^63, 2^63) |
| 8 | each own helper built both formatters; a slot alias | each builds its own; the alias is gone |
| 9 | the `toLocaleString` abort named Object.prototype | an absent key a primitive's prototype owns is named by that prototype |
| 10 | imports, Measurements table, status | done |

- **The reviewer's probes** (`.tmp/rv7732`, 530 runs over both preludes): 0 DIFF, 0 HOSTERR, 0 REFUSE. Every trap
  names its site or its abort body, except one gap shared with numbers: `for (p in v)` over a primitive (BigInt or
  number) traps unnamed in `js.object.for-in-keys`. That is not new, and not this issue's.
- **Gates on 5e3195f7**: loc and func (merge-base and main ecfa2adb), coercion, oracle-ratchet, dead-exports, the
  boundaries inventory, typecheck, lint and ir-fallbacks all pass.
- **Suites**: 7732 (10), 7697 (11), D1, the 3518 realm requirements, 7561, M member access, F1, G1, Ty, T, O3, X,
  7666, 7352, M2 and 7486 pass. Of O4, only "ends a string's length at the run-time abort" fails, and it fails on
  e72e427b too, after main's string-length change.

### Release review of 6fa5c706

| # | Finding | Outcome |
| --- | --- | --- |
| 1 | `hasOwnProperty` / `propertyIsEnumerable` on a BigInt aborted "as a string" | fixed: a BigInt, like a number, owns no property (`false`) |
| 2 | `FormatRadix` duplicated `RadixArgument` | fixed: one `RadixArgument` |
| 3 | `f64` / `test` helpers copied from `runTimeRadix` | fixed: `f64Const` / `booleanOf` in `dynamic-value-types.ts`, used by both |
| 4 | `id(BigInt).call(null, "7")` traps unnamed | rebutted, shared gap: the trap is the kernel's `findOwn` on an identity-only constructor for a key it does not model (`call`). `id(Number).call(null, "7")` and `id(Array).call(null, 2)` trap the same way on this head. Naming it is a kernel change for every identity-only constructor: a follow-up. |
| 5 | `String(BigInt)` traps unnamed | rebutted, the same shared gap (`has` of `toString` on %BigInt%): `String(Number)` and `String(Array)` trap identically |
| 6 | OrdinaryToPrimitive answering a BigInt traps | fixed by 5e3195f7: `String(o)`, `"" + o`, `o == BigInt(…)` and `o + "x"` agree with node (new test), and `o == 5` aborts by name. The probe's object-literal method form `{ toString() { return BigInt("5") } }` is the existing build-time refusal of a checker-typed BigInt return ("closure must have a return type annotation", an abort body), unchanged by this PR |
| 7 | `notThis` was a one-caller list | fixed: `ConversionCall.converting` |

### Left for follow-ups

All of these are named aborts or refusals, so none gives a wrong answer:

- BigInt arithmetic and comparison, and mixed-type `==` (#7526).
- BigInt literals `1n` (refused as before).
- `BigInt.asIntN` / `asUintN` (a refusal by name).
- `toLocaleString`, BigInt wrapper objects, `BigInt(v)` of an object (ToPrimitive), and `BigInt(v)` of an integral number at or beyond 2^63.

### Merges with main (2026-12-05)

The merges of main 68c9c916 and 1a5c3c3f, and of #7731 81826cd5, were reviewed for the guarantees above. The review
found five departures, all fixed on the PR:

| # | Departure | Fix |
| --- | --- | --- |
| 1 | Main's `objectRead` named Object.prototype for every absent key, losing release-review finding 9 | `PropertyGet.prototype`: the realm object a primitive reads through names the key it owns (test: "a key BigInt.prototype owns") |
| 2 | BigInt.prototype's conversion methods read the receiver as every kind its value holds | `receiverKinds`, as Object.prototype.valueOf reads it |
| 3 | The computed-key TypeError message was inlined again beside `framed` | `framed`, one helper |
| 4 | ToNumber's recursion read a method's answer as any primitive | `answers`, as ToString and `+` read it |
| 5 | A one-call `aborted` helper with unused parameters | inlined |

`f64Const` became main's `numberConst`. Main's fix of `tests/issue-7354-o2-object-values.test.ts` (PR #7863) expects
`ProgramObjects` without this issue's `bigintPrototype`; the merge that brought it adds `bigintPrototype: false` to
that test's expected object.

### Merge with main 5d30ff27 (2026-12-05)

Main restructured the realm's plain objects (#7709: `REALM_OBJECT_ROWS` for Math and console) and landed #7731
(#7770). Every file #7731 alone touched now matches main. Resolution, per file:

| File | Kept |
| --- | --- |
| `builtin-prototype-keys.ts` | main's `RealmObject` rows; the rung names lose `math` (main's), keep `bigint`. `BIGINT_ID` is re-exported beside `GLOBAL_OBJECT_ID` |
| `dynamic-object-tag.ts` | main's tag loop over `REALM_OBJECT_ROWS`, then BigInt.prototype's tag, keyed by `FAMILY_PROTOTYPE_OF_PRIMITIVE.bigint` (no catalog import: it would add an ir→runtime edge) |
| `dynamic-prototype-methods.ts` | main's realm-object rungs and console imports, then the `BigInt` rung; `BIGINT_ID` from `builtin-prototype-keys` |
| `dynamic-value-kinds.ts` | main's doc comment with the bigint clause added |
| `native-realm-requirements.ts` | main's `REALM_OBJECT_ROWS` families, then the BigInt family |
| `native-realm-catalog.ts` | main's `plainObjectRows(MATH)` / `(CONSOLE)`, then `bigintRows()` |
| `tests/issue-3518-native-realm-requirements.test.ts` | main's console ids, then the BigInt ids, in catalog row order |
| `scripts/compiler-boundaries.json` | both new entries (`dynamic-bigint.ts`, main's `dynamic-console.ts`) |

The delta review of d0522116 asked to fold the twice-written receiver kinds of a value-reading method:
`thisValueKinds`, beside `thisKinds`.

### Merges with main cd473131 and 5fef13a7 (2026-12-05)

Main brought String split's indexOf helper (#7849), the RegExp constructor (#7699) and one ToBoolean owner (#7739).
Following the lead's rulings, no resolution leaves two mechanisms side by side. Per file:

| File | Kept |
| --- | --- |
| `native-source-objects.ts` | #7732's per-adapter `own` helpers absorb main's `splitIndexOf`: an own helper may name the row whose function it is (`servedAs`). Where the realm serves String indexOf, split calls that row's function; otherwise the helper `split-index-of` is reserved and filled, with main's key and order. String indexOf's adapter is one const (`STRING_INDEX_OF`) both rows use. From #7739, main's `toPropertyDescriptor` over the dynamic value's ToBoolean (`dependencies.toBoolean`); the source objects reserve no ToBoolean of their own |
| `native-dynamic-values.ts` | `selectNativeDynamicValues` takes one realm demand, `NativeRealmValueDemand { toBoolean, bigInts }`, in place of main's `realmNeedsToBoolean` and #7732's `bigIntsCarried`. The one ToBoolean takes the (wide-aware) BigInt arm whenever it is selected and BigInts can reach the carrier, including when only the realm asks for it |
| `native-string-values.ts` | builds that demand: main's `nativeRealmNeedsToBoolean`, and whether the realm holds `%BigInt%` |
| `realm-static-call.ts`, `dynamic-value-legalization.ts` | main's RegExp constructor beside the BigInt one |
| `tests/issue-3518-native-realm-requirements.test.ts` | the BigInt ids, then main's `%RegExp%`, in catalog row order |
| `tests/issue-7354-d1-dynamic-carrier.test.ts` | the selection's calls pass the empty realm demand |
| `tests/issue-7354-o2-object-values.test.ts` | main's `defaultRegExpSplit` (#7849) is added to the expected `ProgramObjects`; the test is red on main 5fef13a7 without it |

New test: a descriptor attribute that is a BigInt (`0n`, `1n`, `2^64`) reads through the one ToBoolean.
