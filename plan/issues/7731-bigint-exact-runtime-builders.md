---
id: 7731
title: "Exact BigInt parse and format as shared runtime builders (BigInt on the Prepared path, part 1)"
status: in-progress
sprint: current
created: 2026-12-03
updated: 2026-12-03
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: refactor
area: runtime, compiler
goal: ir-full-coverage
depends_on: []
related: [7684, 7697, 7525, 7732]
---

# Exact BigInt parse and format as shared runtime builders

Part 1 of 2 (project lead, 2026-12-03). It prepares #7732, which adds a `bigint` kind to the Prepared dynamic value
and a realm `BigInt` global, so acorn's BigInt literals get a real value on the Prepared path (umbrella #7684).

## Problem

Acorn 8.16 makes a literal's `bigint` field from `BigInt(text).toString()`. On the Prepared path the realm has no
`BigInt` (#7697 Part B), so `0xffn` gets `bigint: "0xff"`, where node gives `"255"`. That is check 2217 of the 4,798
M1 and corpus checks (corpus/literals.js `ast.body[1].declarations[0].init.bigint`), measured by the integration
lane on 2026-12-03 by running acorn in a node vm context with no `BigInt`. It is the only check that differs.

A real `BigInt` needs two algorithms that are exact past 64 bits: string to carrier, and carrier to string.
Acorn literals can exceed 2^64. The standalone runtime already has both, but only inside legacy codegen, bound to
`CodegenContext` (`ctx.funcMap`, `ctx.nativeBigInt*TypeIdx`, `mintDefinedFunc`). The native realm the Prepared path
uses (`src/backend/wasmgc/program/native-realm.ts`) has the carrier types, `isBigInt` and exact equality
(`native-bigint.ts`). It cannot call codegen helpers.

## Measurements (main `bd05368b`, 2026-12-03)

| Piece | Where | Bound to ctx by |
|---|---|---|
| exact limb rescan of a validated string: `scanPrefix`, `accumulateDigits`, `buildResult` | `src/codegen/bigint-wide-parse.ts` | nothing (already pure over `ScanTypes`); only `ensureBigIntCtorCarrier` reads ctx |
| validation and i64 StringToBigInt | `src/runtime/wasmgc/values/string-to-bigint-body.ts` | already shared |
| exact wide ToString, radix 2..36 (`bigint_wide_toString_radix`) | `src/codegen/bigint-wide.ts` `ensureWideFormatter` | the body uses only type indices; ctx lookup and `pushHelper` wrap it |
| exact i64 ToString, radix 2..36 (`bigint_toString_radix`) | `src/codegen/bigint-format-native.ts` `emitNativeBigIntFormat` | the body uses only `nativeStrTypeIdx` and `nativeStrDataTypeIdx`; ctx registration wraps it |

On main, the Prepared census of full acorn (`pnpm run dogfood:acorn-prepared --corpus --locate`) refuses before
it reaches BigInt: on main, `RegExp literal has no provider`; on #7761's head `b48e93ac`, `unknown class "RegExp"`.
The acorn-level before and after therefore uses the vm measurement above. The compiled check is #7732's unit
test.

## Implementation Plan

Move instruction builders only. This is no behaviour change and no new Wasm.

1. **New `src/runtime/wasmgc/values/bigint-wide-parse-body.ts`** (layer `native-runtime`, entry in
   `scripts/compiler-boundaries.json` beside `string-to-bigint-body.ts`):
   - It contains `scanPrefix`, `accumulateDigits`, `buildResult` and their local-slot constants, moved verbatim
     from `src/codegen/bigint-wide-parse.ts`.
   - It exports one builder: the rescan after the validating call, parameterised by a `ScanTypes`-shaped record of
     type handles and by the local layout. It returns `Instr[]` plus the locals list.
   - `ensureBigIntCtorCarrier` keeps the ctx lookups, the `__bigint_ctor` call and the registration, and splices
     the builder's output in.
2. **New `src/runtime/wasmgc/values/bigint-to-string-bodies.ts`** (layer `native-runtime`), with two builders
   moved verbatim:
   - `buildI64ToStringRadixBody({ nativeStr, data })`: the body and locals of `bigint_toString_radix(i64, i32)`.
   - `buildWideBigIntToStringRadixBody({ wide, limbs, nativeStr, data })`: the body and locals of
     `bigint_wide_toString_radix(anyref, i32)`.
   - `emitNativeBigIntFormat` and `ensureWideFormatter` keep their ctx lookups and registration and call these.
3. **No consumer in the native realm yet.** #7732 adds the realm rows that call these builders. Every export of
   the new files has its legacy caller, so `check:dead-exports` holds.

**Reuses:** the existing pure scanner pieces and `string-to-bigint-body.ts`, the layout constants in
`bigint-carrier-layouts.ts` (`WIDE_FIELD_SIGN`/`MAG`), and `string-layouts.ts` for the `$NativeString` shape.
**Removes:** nothing duplicated. It makes the bodies shareable, so #7732 does not write a second exact
parser or formatter.

## Acceptance criteria

1. **Bytes.**
   - `npx tsx scripts/byte-diff-corpus.mts --corpus sample` against a base checkout shows 0 changed outputs. The
     sample covers both gc and standalone.
   - Standalone programs that use `BigInt("…")` past 2^64, `.toString(radix)` of a wide value and of a narrow value
     compile byte-identically before and after. Checked with a scratch script over these programs.
   - `npm run -s check:prepared-bytes` is identical to base.
2. **Tests.** The existing legacy BigInt suites that exercise these helpers pass unchanged:
   `tests/issue-6656*.test.ts`, `tests/issue-6642*.test.ts`, `tests/issue-1644*.test.ts` (scoped run).
3. **Code quality.**
   - Each builder is moved verbatim (`git diff --color-moved` shows the bodies as moved).
   - No builder takes a `CodegenContext`.
   - No new function exceeds the func budget; the codegen files shrink.
   - No grant is expected; any grant is justified here, dated.
4. **Gates.** loc, func, coercion, oracle-ratchet, dead-exports, compiler-boundaries inventory and typecheck all
   pass.

## Result

Measured 2026-12-03 on branch head over base `35620698` (main `bd05368b` plus the plan commit). The base tree was a
file copy of `src/` with the three codegen files taken from `HEAD`.

### Exported builders

- `buildBigIntCtorCarrierRescan(types: ScanTypes, flatten: FuncHandle): { locals: LocalDef[]; body: Instr[] }` in
  `src/runtime/wasmgc/values/bigint-wide-parse-body.ts`, with
  `ScanTypes = { str, data, limbs, wide, narrow, anyStr: TypeHandle }`. The body expects the operand's validated low
  64 bits (i64) on the stack and param 0 the `externref` operand; the caller prepends its validating call. The
  locals are slots 1..16; a caller's own locals go after them.
- `buildI64ToStringRadixBody(types: BigIntStringTypes): { locals; body }` and
  `buildWideBigIntToStringRadixBody(types: WideBigIntStringTypes): { locals; body }` in
  `src/runtime/wasmgc/values/bigint-to-string-bodies.ts`, with `BigIntStringTypes = { nativeStr, data }` and
  `WideBigIntStringTypes = BigIntStringTypes & { wide, limbs }`.

The two formatters' copies of "write a char at the cursor" and "digit to char code" became one helper each
(`writeAtCursor`, `digitChar`) in the new file; the emitted instructions are unchanged.

### Bytes

| Check | Result |
|---|---|
| `.tmp/bigint-bytes.mts`, standalone, `.ts` and `.js` entries: wide `BigInt("0b1" + "0".repeat(128))`, wide `.toString(16)`, `(255n).toString(2)`, `String(BigInt(x))`, and all of them in one module (all three helpers present in the binary) | 10/10 sha256 identical |
| `npm run -s check:prepared-bytes` (804 rows, base vs head) | identical |
| `byte-diff-corpus.mts --corpus sample` (2,744 compiles; default and wasi; test262 input from a shallow clone of tc39/test262 HEAD, the submodule was not checked out) | IDENTICAL: 2,222 identical binaries, 522 compile errors equal on both, 0 differ, 0 crash, 0 order-dependent |

### Tests

`npm test -- tests/issue-6656*.test.ts tests/issue-6642*.test.ts tests/issue-1644*.test.ts`: 11 files, 70 tests
pass.

### Line counts

| File | Before | After |
|---|---|---|
| `src/codegen/bigint-wide-parse.ts` | 400 | 71 |
| `src/codegen/bigint-format-native.ts` | 168 | 57 |
| `src/codegen/bigint-wide.ts` | 939 | 755 |
| `src/runtime/wasmgc/values/bigint-wide-parse-body.ts` | new | 349 |
| `src/runtime/wasmgc/values/bigint-to-string-bodies.ts` | new | 324 |

### Gates

loc (merge-base and `LOC_GATE_BASE=bd05368b`), func (both bases), coercion, oracle-ratchet, dead-exports,
compiler-boundaries inventory (`inventoryValid: true`, no errors), typecheck, lint and prettier pass. No budget
grant.
