---
id: 7697
title: "Prepared path: direct parseInt / parseFloat calls, and the BigInt guard (#7350 slice B2c-3)"
status: in-progress
sprint: current
created: 2026-12-02
updated: 2026-12-02
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir, compiler
goal: ir-full-coverage
depends_on: []
related: [7684, 7350, 7354, 7525]
# 2026-12-02: src/ir/from-ast.ts +6: two import names (`lowerRealmParseCall`, `unprovidedGlobalDetail`), the
# `preparedParseCall` member of `IrFromAstResolver` (the interface lives in this file) with its doc line, and the
# two-line dispatch in `lowerPreparedConversionCall`. The lowering itself is in realm-static-call.ts and the
# refusal text in identifier-read.ts; nothing here can move further out.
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
- **ToString** is the lane's existing `dyn.to_string` route (`lowerToStringOperand`'s rule); a Symbol argument throws
  a TypeError as that route already does.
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

## Result

(filled at PR time)
