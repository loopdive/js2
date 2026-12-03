---
id: 7732
title: "Prepared path: a bigint kind on the dynamic value and the realm BigInt global (BigInt on the Prepared path, part 2)"
status: in-progress
sprint: current
created: 2026-12-03
updated: 2026-12-03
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
     `src/ir/program/dynamic-bigint.ts`, a sibling of `dynamic-date.ts`. It covers the call, `new BigInt` (the
     TypeError) and a call through the value alike.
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
   - `@@toStringTag` is a symbol key the catalog cannot express, so it is not modelled.
6. **SyntaxError.**
   - The legalization raises it with `js.object.create-error` (selector SyntaxError).
   - The BigInt family lists `%SyntaxError%` under `throws`, the mechanism Array uses for RangeError. The
     constructor is held exactly where the Error family is.
   - RangeError and TypeError are the existing `create-range-error` / `create-type-error` contracts.
7. **Backend arms.**
   - `js.value.is_bigint` is a dynamic-value row (`__js_is_bigint`).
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
