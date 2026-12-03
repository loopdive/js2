---
id: 7697
title: "Prepared path: direct parseInt / parseFloat calls, and the BigInt guard (#7350 slice B2c-3)"
status: done
sprint: current
created: 2026-12-02
updated: 2026-12-03
completed: 2026-12-03
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir, compiler
goal: ir-full-coverage
depends_on: []
related: [7684, 7350, 7354, 7525, 7708]
# 2026-12-02: src/ir/from-ast.ts +12: two import names, the `preparedParseCall` member of `IrFromAstResolver`
# (the interface lives in this file) with its doc line, the dispatch in `lowerPreparedConversionCall`, and the
# split of `lowerToStringOperand` into lower + `toStringOfOperand` so the parse call shares `String(v)`'s
# conversion instead of a second one (review finding 3). The lowering itself is in realm-static-call.ts.
loc-budget-allow:
  - src/ir/from-ast.ts
---

# #7697 — Prepared path: direct `parseInt` / `parseFloat` calls, and the BigInt guard

Lane L7697 of the acorn umbrella #7684 (milestone M1). In #7350's slicing this is **B2c-3**: B2c-1 (PR #7323) moved
the `parseFloat` / `parseInt` bodies to `src/runtime/wasmgc/values/parse-number-bodies.ts` "so the realm can bind them
without a second implementation"; this slice binds them on the Prepared lane for the direct call form. The value form
(`var p = parseInt`, `Number.parseInt`) stays with B2b's catalog rows, which will reference the same two contracts.

## Problem (measured 2026-12-02, main `d93a7ae7`, probe `.tmp/p7697.mts`, strict Prepared entry, standalone)

| source | result |
| --- | --- |
| `function f(s){ return parseInt(s, 8); }` | compiles; `f` is an abort body: `direct call to "parseInt" has no exact AST-site plan in f` (`call-graph-closure`) |
| `function f(v){ return parseFloat(v); }` | same, for `parseFloat` |
| `var out = "" + parseInt("17", 8);` (top level) | compile refusal, same detail in `<module-init>` |
| `typeof BigInt` | refusal: `identifier "BigInt" is not in scope` (`body-shape-rejected`) |
| `typeof BigInt !== "undefined" ? BigInt(s) : null` in `f` | `f` is an abort body, same detail |
| `typeof Zork !== "undefined" ? Zork(s) : null` (no symbol anywhere) | already compiles and returns `null` (the absent-global fold, #7354 Ty) |

acorn 8.16 sites (session A1's census): 4 `parseInt` / `parseFloat` calls in `readInt` / `readRadixNumber` /
`readNumber`, 2 `BigInt` guards in `readNumber` / `readRadixNumber`.

Why: the Prepared lane does not hold the `native-global-function-call` capability (`PREPARED_LANE_CAPABILITIES`,
`program-source-units.ts`), and that arm (`ambient-global-function-call.ts`) admits only checker-typed string / number
operands anyway; acorn's are dynamic. `BigInt` has a lib symbol, so `absentGlobal` (`source-dynamic-contracts.ts`)
says "not absent", and the realm holds no value for it. The IR has no BigInt value at all (`bigint-operand-refusal.ts`,
#7525: no literal arm, no carrier kind, `typeof x === "bigint"` folds to false).

## Implementation Plan

### Part A — `parseInt(string[, radix])` / `parseFloat(string)` as two realm-served contracts

The model is `js.object.string-trim`: one row in the realm's contract table, demand-driven (a function is reserved
only for a contract some call names), so a program that calls neither keeps its bytes.

| layer | module | change |
| --- | --- | --- |
| contract | `src/ir/runtime/contracts/manifest.ts` | `js.object.parse-int`, `js.object.parse-float` join `ORDINARY_OBJECT_RUNTIME_FEATURES` and the provider ids at the same index |
| contract | `src/ir/runtime/ordinary-object-callables.ts` | two `DECLARATIONS` rows: `(externref, f64) -> f64` and `(externref) -> f64` |
| backend | `src/backend/wasmgc/resources/native-source-objects.ts` | two `ROWS` entries whose bodies are `buildParseIntDefinition` / `buildParseFloatDefinition` (B2c-1), with `flatString` = the flat-string prelude `string-trim` already uses (the IR has done ToString; no ToString arm). parseFloat's `powerResources` are the string-number scanner's existing `__pow10_f64` global and array type, passed in as a dependency: no second table |
| backend | `src/backend/wasmgc/program/native-realm.ts` | passes the scanner reservations to `reserveNativeSourceObjectResources` |
| source plan | `src/frontend/builtins/prepare-number-conversion.ts` | `ambientConversionCalls`' name union gains `parseInt` / `parseFloat`; `prepareConversionResolvers` returns the two plans. Same evidence as `Number` / `isNaN`: the lib declaration, the pristine global, no spread |
| flow rule | `src/ir/program-source-units.ts` | the two plans join the `converts` predicate (an argument of a converting call takes no contextual type) |
| lowering | `src/ir/realm-static-call.ts` | `lowerRealmParseCall`, beside `lowerRealmConversionCall` and sharing `realmToNumber` / `dynamicStoreOperand`: every argument evaluated in source order (extras dropped), then ToString of the first (absent: the string `"undefined"`), then for `parseInt` ToInt32 of the radix (absent: 0, which the body reads as "no radix"), then the contract call |
| lowering | `src/ir/from-ast.ts` | `lowerPreparedConversionCall` dispatches the two plans (a few lines; no new arm elsewhere) |

Details the implementation must get right:

- **Order** (§19.2.5 / §19.2.4): both argument expressions are evaluated, then ToString(string), then
  ToNumber(radix). An object's `toString` runs before the radix's `valueOf`.
- **Radix is ToInt32**, not a saturating truncation: `parseInt("ff", 4294967312)` is 255. The body truncates with
  `i32.trunc_sat_f64_s`, so the IR converts first (reuse the IR's existing ToInt32 lowering; do not write one).
- **ToString** is `String(v)`'s conversion of an evaluated operand, shared with it (`toStringOfOperand`, the second
  half of `lowerToStringOperand`).
- **No change** to `ambient-global-function-call.ts` (the ordinary pipeline's typed arm) and none to
  `PREPARED_LANE_CAPABILITIES`: that capability names legacy's provider, which this lane does not have.

Reuse: B2c-1's two body builders, `string-trim`'s flat-string prelude, the scanner's pow10 resources, the conversion
plan machinery, `realmToNumber`. Duplicate removed: none exists yet on this lane; the plan avoids creating one (no
second parser, no second pow10 table, no second plan builder). If the flat-string prelude is today written inline in
`string-trim-body.ts`, it becomes one exported helper used by all three rows.

### Part B — BigInt

Decision: **the Prepared path has no BigInt value, so its realm has no `BigInt` global.** `typeof BigInt` answers
`"undefined"`, which is what the realm provides and what a pre-ES2020 engine answers; acorn's guard
`typeof BigInt !== "undefined" ? BigInt(str) : null` then takes its `null` arm, acorn's own documented behaviour on
such an engine. Nothing fakes a BigInt. This is a deliberate, documented divergence from node until the IR gets a
BigInt carrier (#7525's follow-up); the entry is removed then.

- `src/ir/source-dynamic-contracts.ts`, `absentGlobal`: beside "no symbol anywhere", a name in a one-entry set of
  standard globals this realm lacks by design (`BigInt`), when the global is pristine (no source declares or writes
  it). The existing absent-global machinery (`classifyIdentifierRead` → `absent-global`, `absentGlobalTypeof`, the
  `?:` fold `foldedAmbientConditionArm`) then serves `typeof BigInt` and the guard with no new arm. The doc comment
  above `absentGlobal` is updated: an unprovided global the path *will* provide still refuses; one whose value kind
  does not exist is absent.
- A read or call of `BigInt` outside a `typeof` (reachable code: `BigInt(1)`) keeps refusing its unit, with a named
  reason instead of "not in scope" / "no exact AST-site plan": one detail helper in `src/ir/identifier-read.ts`
  (`"BigInt" is not provided on this path: the IR has no BigInt value (#7525)`), used by the unresolved-read site and
  the direct-call site of `from-ast.ts`.

### Not in scope

`parseInt` / `parseFloat` as values and `Number.parseInt` (B2b); RegExp arguments (#7689) and `.replace` on dynamic
strings (#7693); BigInt values; the ordinary pipeline.

### Acceptance

1. `tests/issue-7697-prepared-parse-number.test.ts`, `agreesWithNode` (batched sub-checks, dynamic operands):
   - `parseInt`: radix absent / `undefined` / 0 / 8 / 16 with and without `0x`, 2, 36, 37, 1, `4294967312`; inputs
     `" -12px"`, `""`, `"+7"`, `"0x"`, `"-0"` (sign of zero), a number, `null`, an object with `toString`; argument
     evaluation and conversion order; an extra argument evaluated.
   - `parseFloat`: `"1e3"`, `".5"`, `"Infinity"`, `"-Infinity"`, `"  3.14abc"`, `""`, `"1e"`, `"0x10"`, a number.
   - The acorn shapes: `parseInt(str, 8)` and `parseFloat(val)` inside functions with dynamic parameters.
2. BigInt: `typeof BigInt` is `"undefined"` and the acorn guard returns `null` (explicit expectations, with the
   divergence stated in the test); `BigInt("1")` in a function aborts at run time with the named reason
   (`abortsAtRunTime`); a program that declares its own `BigInt` is untouched.
3. `npm run -s check:prepared-bytes`: identical to base except rows that name `parseInt` / `parseFloat` / `BigInt`,
   each listed. Ordinary pipeline and gc bytes unchanged (`scripts/byte-diff-corpus.mts --corpus sample`).
4. Code quality: no new file under `src/` unless a helper is shared by three users; each layer's change sits beside
   its sibling in the sibling's shape (table rows, not new branches); `from-ast.ts` grows by the dispatch only; no
   budget grant expected (any grant is justified here, dated).
5. Related existing tests pass; an expectation changes only where the refusal correctly moved, listed in the PR.

## Result (2026-12-03, branch merged with main `d61e7403`)

Landed as planned, with these differences:

- **BigInt outside `typeof` throws a ReferenceError instead of refusing by name.** Main `d61e7403` (#7586) moved
  the absent-name rule to `builtin-global-binding.ts` and gave a read or call of an absent name a real
  `ReferenceError: X is not defined`. Merged onto it, `BigInt` is absent like any undeclared name: `BigInt(s)` and
  `var b = BigInt` throw `ReferenceError: BigInt is not defined`, what an engine without BigInt does, and the `if` and
  `&&` guard forms work as well as `?:`. The plan's named-refusal helper had no reachable caller left and is removed.
  The exception lives inside that rule (`builtinGlobalFacts.absent`, constant `UNPROVIDED_GLOBAL`): it relaxes only
  the two checks a lib-declared name fails (the checker symbol, the provided-name list) and keeps every write and
  escape guard, so `Object.prototype.BigInt = 5; typeof BigInt` refuses as on main. `identifier-read.ts` and
  `source-dynamic-contracts.ts` have no diff; the flow rule's exemption is one more arm of the `converts` predicate
  in `program-source-units.ts` (a call of an absent name types no operand).
- A script's own top-level `var BigInt = function () {}` or `function BigInt() {}` refuses as before this issue
  ("BigInt operand (#7526)" / "not in scope"); only a nested declaration, or a top-level non-function value, runs.
- `src/ir/from-ast.ts` grows by 12 lines, not "the dispatch only": the review asked for one ToString conversion, so
  `lowerToStringOperand` is split into lower + `toStringOfOperand` (convert an evaluated value), which the parse call
  takes as a callback. Grant in the frontmatter.
- `flattenStringParam` (new, `string-flatten-bodies.ts`) replaces the same four-instruction prelude in
  `string-trim-body.ts`, `string-number-bodies.ts`, `json-bodies.ts` and `string-exotic-bodies.ts`, and serves the two
  new rows. `to-primitive-method-bodies.ts` has the prelude over local 1, not the parameter, and keeps it.

Measured (probe and tests on this branch):

| source | before (main `d93a7ae7`) | after |
| --- | --- | --- |
| `parseInt(s, 8)`, `parseFloat(v)` in a function, dynamic operands | abort body | agrees with node |
| top-level `parseInt("17", 8)` | compile refusal | agrees with node |
| `typeof BigInt` | refusal, "not in scope" | `"undefined"` |
| `typeof BigInt !== "undefined" ? BigInt(s) : null` | abort body | `null` |
| `BigInt(s)` unguarded, `var b = BigInt` | abort body | `ReferenceError: BigInt is not defined` |
| `if (typeof BigInt !== "undefined") return BigInt(s);`, `typeof BigInt === "function" && BigInt(s)` | abort body | the guard's other arm |

- `tests/issue-7697-prepared-parse-number.test.ts`: 9 tests pass. `tests/issue-7354-t-truthiness-null.test.ts`: the
  row that pinned the `parseInt` refusal is removed, because that refusal is what this issue retires.
- `check:prepared-bytes`: 803 of 804 proving programs identical to base; row 583
  (`function stringToNumber(v) { return parseInt(v); }`) differs because it now lowers.
- `tests/issue-6969-parse-number-tostring.test.ts`: the same 8 parseFloat rows fail on the base checkout and on this
  branch (ordinary pipeline, known since #7350 B2c-1).

Known limits, all in the shared native bodies (`parse-number-bodies.ts`, the ordinary standalone pipeline has them
too) and newly reachable on this path; tracked in #7708:

- `parseInt` accumulates in f64, so a decimal string of 19 or more digits can be one ulp off
  (`parseInt("9223372036854775807")`); 16- and 20-digit probes agree.
- `parseFloat("2.5e-324")` is 0 where node gives 5e-324 (rounding at the smallest subnormal).

Not served, by design or by another lane: `new BigInt(x)` keeps its `unknown class` refusal; `parseInt` as a value,
with a spread argument or as `parseInt?.()` refuses by name (B2b).

### Adversarial review (fresh agent, on `217adbc5`): "not met, 6 findings to fix or rebut" — all addressed

| # | finding | outcome |
| --- | --- | --- |
| 1, 2 | long-digit `parseInt`, `parseFloat("2.5e-324")` wrong in the shared body | not fixed here (changing the body changes the ordinary pipeline's bytes); documented above and in the test file, follow-up #7708 |
| 3 | second ToString helper (`realmToString`) | fixed: deleted, shares `toStringOfOperand` |
| 4 | `flattenStringParam` had two users, copies remained | fixed: three more copies folded |
| 5 | one-entry Map plus two functions for one name | fixed: one predicate; the detail helper is gone after the merge |
| 6 | `absentCallee` exempted every absent callee | superseded by the release review: the exemption asks the one absent rule |
| 7 | `preparedParseCall` answers a name, siblings a boolean | rebutted: `preparedObjectCreateCall` is the precedent for a discriminant, and one plan keeps one dispatch; the union is one exported type on the IR side now |
| 8 | refusal detail lacks `in <func>` | moot: no refusal detail remains |
| 9 | radix round trip i32 → f64, unused `arg` local in the bodies | rebutted: both come from reusing B2c-1's body interface unchanged, which keeps the ordinary pipeline's bytes |
| 10 | test gaps | added: white space, `0X`, radix NaN / ±Infinity / negative / object, a program's own `parseInt`, the refusals by name. The plan's Symbol claim is dropped: a program naming `Symbol` refuses earlier on this path |

Verified sound by the reviewer's probes (about 190 cases against node): ToInt32 of the radix, evaluation and
conversion order, manifest index alignment, the scanner dependency, no program that ran before answers differently.

### Release review (lead's reviewer, on `c7122ad6`): request changes — fixed

Blocking: the merge resolution ORed the BigInt predicate onto main's absent rule and so skipped its write and escape
guards (`Object.prototype.BigInt = 5; typeof BigInt` answered "undefined" where main refuses). Fixed as described
above; three refusal rows added to the test (a store, a store through an alias, `defineProperty`). Optional findings
taken: the predicate moved to `builtin-global-binding.ts`, status set, #7708 filed, the top-level `BigInt` note added.
