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

**Revised structure (2026-12-03, after the adversarial review of `f2d34c91`).** The first cut exported the whole
`__bigint_ctor_carrier` body (legacy's param-0 ABI, fixed slots 1..16, the `__bigint_ctor` i64 on the stack, and the
wide pass-through / non-string dispatch). It is split now:

- `bigint-wide-parse-body.ts` holds only the scan: `buildExactBigIntFromStringLocals` /
  `buildExactBigIntFromStringBody`, layout-parameterised by a `base` slot, like `buildStringToBigIntLocals` /
  `buildStringToBigIntBody`. It reads a flat `$NativeString` local and the value's low 64 bits from a local.
- Validation stays the caller's job. A validating limb scan would emit different instructions, and legacy's bytes
  must not move. The native realm (#7732) validates with the existing `buildStringToBigIntBody` (its `onInvalid`
  throws, its i64 is the low 64 bits), then runs this scan: two passes, no second validator.
- The `__bigint_ctor_carrier` operand dispatch moved back to `src/codegen/bigint-wide-parse.ts`.
- The formatters are `build…Definition`s over `NativeStringLayout` and `BigIntCarrierTypes`. The wide one is split
  into the zero-limb trim, the division step and the shared string tail.

**Reuses:**

- `BigIntCarrierTypes` (`bigint-carrier-body.ts`) and `NativeStringLayout` (`string-layouts.ts`) as the type records.
- `WIDE_FIELD_SIGN`/`MAG` (`bigint-carrier-layouts.ts`) and `buildStringToBigIntBody` as the realm's validator.

**Adds:**

- `string-layouts.ts`: `NATIVE_STR_FIELD_LEN`/`OFF`/`DATA`. No `$NativeString` field constants existed before; about
  70 runtime sites still use bare field numbers.
- `string-layouts.ts`: `nativeStringBoundsInstrs`, the `data/start/end` load of a flat string.
- `emit-idioms.ts`: `whileLoopInstrs`.
- `bigint-primitive-bodies.ts`: `boxBigIntInstrs`.
- `string-whitespace.ts`: `skipLeadingWhitespace`.
- `codegen/native-strings-shared.ts`: `nativeStringLayoutOf(ctx)`.

**Removes these duplicates:**

- the flat-string bounds load (`string-to-bigint-body.ts` and the limb scan);
- the leading-whitespace loop (`trimStringBounds` and the limb scan);
- the `block { loop }` nest (`counterLoopInstrs`, both formatters, the limb scan, `trimStringBounds`, the i64
  scanner's digit loop);
- the narrow-carrier box (`buildBoxBigIntBody` and the limb scan);
- the formatters' cursor write, digit char and `$NativeString` tail;
- the `NativeStringLayout` literal in `registry/imports.ts`.

The two StringToBigInt scanners are not folded. See "Follow-up" below.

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

Measured 2026-12-03 on the revised head, against base `35620698` (main `bd05368b` plus the plan commit). The base
tree is a file copy of `src/` with every touched file taken from `35620698`.

### Exported builders

`src/runtime/wasmgc/values/bigint-wide-parse-body.ts`:

- `buildExactBigIntFromStringLocals(layout: NativeStringLayout, carriers: BigIntCarrierTypes): LocalDef[]`: the 13
  scan slots, in order, from `base`.
- `buildExactBigIntFromStringBody(layout, carriers, flatLocal, low64Local, base): Instr[]`.
  - On entry: `flatLocal` holds a flat `$NativeString` that is a valid StringIntegerLiteral; `low64Local` holds its
    value wrapped to i64; the slots from `base` hold their zero defaults.
  - It is a function tail with result `externref`: it `return`s the narrow carrier, or leaves the wide carrier on
    the stack at the end.

`src/runtime/wasmgc/values/bigint-to-string-bodies.ts`:

- `buildI64ToStringRadixDefinition(layout: NativeStringLayout): { locals: LocalDef[]; body: Instr[] }`:
  `(i64 value, i32 radix) -> externref`.
- `buildWideBigIntToStringRadixDefinition(layout: NativeStringLayout, carriers: BigIntCarrierTypes): { locals; body }`:
  `(anyref value, i32 radix) -> externref`; the value must already be known to be a `$BigIntWide`.

### Bytes

| Check | Result |
|---|---|
| `.tmp/bigint-bytes.mts`, standalone, `.ts` and `.js` entries: wide `BigInt("0b1" + "0".repeat(128))`, wide `.toString(16)`, `(255n).toString(2)`, `String(BigInt(x))`, `Number`/`trim`/`parseFloat`/`BigInt` of one dynamic string, and all of them in one module (all three helpers are in the binary) | 12/12 sha256 identical |
| `npm run -s check:prepared-bytes` (804 rows, base vs head) | identical |
| `byte-diff-corpus.mts --corpus sample` (2,744 compiles on default and wasi; test262 from a shallow clone of tc39/test262 HEAD, because the submodule was not checked out) | IDENTICAL: 2,222 identical binaries, 522 compile errors equal on both, 0 differ, 0 crash, 0 order-dependent |

### Tests

- `npm test -- tests/issue-6656*.test.ts tests/issue-6642*.test.ts tests/issue-1644*.test.ts`: 11 files, 70 tests
  pass.
- The suites that import the touched shared modules pass: `tests/issue-3105.test.ts`, `issue-3518-native-bigint-primitive-bodies`,
  `issue-3518-native-resource-declarations`, `issue-3518-native-string-utf8-rope` and `issue-3518-symbolic-support-ref`
  (5 files, 138 tests).

### Line counts

| File | Before | After |
|---|---|---|
| `src/codegen/bigint-wide-parse.ts` | 400 | 106 |
| `src/codegen/bigint-format-native.ts` | 168 | 55 |
| `src/codegen/bigint-wide.ts` | 939 | 752 |
| `src/runtime/wasmgc/values/bigint-wide-parse-body.ts` | new | 333 |
| `src/runtime/wasmgc/values/bigint-to-string-bodies.ts` | new | 272 |
| `src/runtime/wasmgc/values/string-to-bigint-body.ts` | 318 | 297 |
| `src/runtime/wasmgc/values/string-whitespace.ts` | 41 | 65 |
| `src/runtime/wasmgc/values/string-layouts.ts` | 199 | 228 |
| `src/runtime/wasmgc/values/emit-idioms.ts` | 68 | 69 |
| `src/runtime/wasmgc/values/bigint-primitive-bodies.ts` | 21 | 30 |
| `src/codegen/native-strings-shared.ts` | 179 | 193 |
| `src/codegen/registry/imports.ts` | 1894 | 1887 |

### Gates

All pass, with no budget grant:

- loc and func budgets, against the merge base and with `LOC_GATE_BASE=bd05368b`;
- coercion-sites, oracle-ratchet and dead-exports;
- compiler-boundaries inventory (`inventoryValid: true`, no errors);
- typecheck, lint and prettier.

`scripts/compiler-boundaries.json` lists the two new files as `native-runtime`. It also records the remaining
boundary of `bigint-wide-parse.ts` and `bigint-format-native.ts`.

## Follow-up: one StringToBigInt scanner (id not yet allocated)

The allocator could not run here (`claim-issue --allocate` exit 6: gh is unauthenticated, so it could not scan the
open PRs). The lane owner allocates the id and files this as its own issue, status `backlog`.

`string-to-bigint-body.ts` (validating i64 scan, used by `__bigint_ctor`) and `bigint-wide-parse-body.ts` (exact limb
rescan) scan the same grammar: whitespace, a decimal sign or a `0x`/`0o`/`0b` prefix, digits. Fold them into one
validating limb scan with an `onInvalid` arm that also answers the low 64 bits. Then `__bigint_ctor` and
`__bigint_ctor_carrier` make one pass. The fold changes legacy's emitted bytes, so it needs its own measured PR,
outside the byte-identical refactor of #7731. Acceptance:

- one grammar implementation;
- test262 `BigInt` / StringToBigInt rows unchanged on the standalone and IR lanes;
- the `tests/issue-6642*` and `tests/issue-6656*` suites pass.
