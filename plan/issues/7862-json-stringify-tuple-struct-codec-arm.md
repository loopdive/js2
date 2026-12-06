---
id: 7862
title: "Native JSON.stringify refuses every tuple-typed value, including `await Promise.all([a, b])` (standalone too)"
status: ready
assignee: ttraenkler/T-main-red2
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
goal: ir-full-coverage
sprint: current
related: [1599, 5269, 5367, 7020, 6651]
---

# #7862 — Native JSON.stringify refuses tuple-typed values

## Problem

`JSON.stringify(t)` is a compile error whenever `t` has a TypeScript tuple type:

> Codegen error: JSON.stringify of this value is not yet supported by the native JSON provider (#1599).

That includes the common `const r = await Promise.all([p, q]); JSON.stringify(r)`, because TypeScript types `r` as a
tuple. It makes `tests/issue-5367-await-promise-all-inline.test.ts` fail in `beforeAll`: rows p2, p3 and p7 each hit the
refusal, so the whole file is red on main.

Reproduced 2026-12-06 on main `a4ad900ac` with a `.tmp` probe:

| source | `--target gc` | `--target standalone` |
| --- | --- | --- |
| `.js`: `const r = await Promise.all([Promise.resolve(1), Promise.resolve(2)]); JSON.stringify(r)` | refused | refused |
| `.ts`: the same, typed | refused | refused |
| `.ts`: `const t: [number, string] = [1, "a"]; JSON.stringify(t)` | refused | refused |
| `.ts`: `const t: [number, number] = [1, 2]; JSON.stringify(t)` | refused | refused |
| `.js`: `const ps = [p, q]; JSON.stringify(await Promise.all(ps))` (`number[]`) | compiles | — |

Standalone refuses too, so this is not a JS-host-only gap.

## Cause

Two parts.

1. **The guard.** It lives in `src/codegen/expressions/call-namespace-static.ts`, in the dynamic-codec branch under
   "(#2166 PR-A/PR-B)". It reads `const isTupleValue = ctx.oracle.typeFactOf(expr.arguments[0]!).kind === "tuple"`.
   The codec runs only when `!isTupleValue || arrayLiteralForCodec !== undefined || proxyShapedValue`, at both route
   conditions (compact/indent and replacer). That guard came in with 2fd19eee45 (#1599). Its stated reason is that a
   tuple is "a closed positional struct no codec arm reads".
2. **The representation.** The reason holds: the value really is that struct.
   - In standalone WAT, `r` from `await Promise.all([...])` is `(local $r (ref null 62))`. That is the same
     `__tuple_N` struct a `[number, number]` literal gets (`struct.new 62`).
   - The awaited array is copied into the struct (`__tup_mat_*`, `buildTupleFromIterableFallback` in
     `src/codegen/type-coercion.ts`).

   So a guard that checks the representation instead of the type fact would refuse the same values. The gap is that
   the codec has no arm for tuple structs.

   Correction to the first report to the lead, which said the Promise.all result is "an ordinary array at runtime": that
   was wrong. The local holds the closed tuple struct.

The legacy path went red after #5367 was closed on 2026-09-12: gc JSON moved from the host import to the native
codec (#6672 / #6979). This is inferred, not bisected.

## Implementation Plan

**Where.** `emitJsonCodecValueAsAnyref` in `call-namespace-static.ts`. This is the one function that normalises every
`JSON.stringify` route's value into the codec's `anyref` ABI. Nothing changes in the codec itself.

**The arm.** Compile the value. If its result is `ref`/`ref_null` to a tuple struct, open it into an `$ObjVec` before
the `anyref` widening:

- Reuse `ensureObjVecBuilders` (`__objvec_new`, `__objvec_push`), exactly as `emitJsonArrayLiteralAsObjVec` does.
- For each field `i`, emit `struct.get typeIdx i`, then convert it to `externref` with `coerceType`, then
  `__objvec_push`.
- A null tuple ref serialises as `null`: guard with `ref.is_null`.
- A field that is itself a tuple struct recurses through the same arm, so `[[1, 2], 3]` works.
- One helper, `emitTupleStructAsObjVec(ctx, fctx, typeIdx)`, next to `emitJsonArrayLiteralAsObjVec`, shares that
  function's push loop. The element emitter is factored out, so the two functions do not each carry a copy.

**The representation query.** Use the compiled `ValType`, not the TS type fact.

- `tupleStructFields(ctx, typeIdx)` in `src/codegen/expressions/spread-arguments-call.ts` already answers "is this a
  `__tuple_N` struct, and what are its fields". It is exported, with two callers.
- No `ref.test` is needed, because the type is static at the call site. The canonical-aliasing hazard that #7020
  guards against (`collectTupleArrayCarrierTypeIdxs`) is about runtime `ref.test`, so it does not apply here.

**The guard.** Delete `isTupleValue` and its two uses in the route conditions. Tuples then take the codec like any
other value, and the arm above handles them. `arrayLiteralForCodec` stays, because array literals still go through
`emitJsonArrayLiteralAsObjVec`.

**Leave it better.** The same tuple-shape check exists three times:

- `tupleStructFields` (exported);
- `isTupleShapedStruct` in `src/codegen/expressions/assignment.ts` (~l.1992), which adds the `tupleTypeMap` lookup for
  empty tuples;
- an inline `isTupleStruct` in `assignment.ts` (~l.3335).

Fold all three into one predicate placed next to `getOrRegisterTupleType` (`src/codegen/index.ts`), with the
empty-tuple handling made explicit, and have every caller use it. If that refactor touches more than these sites, file
it as a separate issue and link it here instead.

**Byte identity.**

- The JS-host lane: gc output changes only for programs that currently fail to compile. Check with the gc sample
  byte-diff and `check:prepared-bytes`.
- Standalone: the same holds.

## Tests

New file `tests/issue-7862-json-stringify-tuple.test.ts`, run on both `--target standalone` and gc:

- `await Promise.all([Promise.resolve(1), Promise.resolve(2)])` gives `"[1,2]"`.
- A real tuple literal `const t: [number, string] = [1, "a"]` gives `'[1,"a"]'`. It must serialise correctly, not
  stay refused.
- A nested tuple `[[1, 2], 3]` gives `"[[1,2],3]"`.
- An `undefined` element `[1, undefined]` gives `"[1,null]"` (§25.5.2.6 SerializeJSONArray).
- The replacer route: `JSON.stringify(t, null, 2)` matches Node.
- A tuple-typed function parameter gives the same output as Node.

Also: `tests/issue-5367-await-promise-all-inline.test.ts` goes green, with no edit to that file.

Existing tests stay green: the #1599, #5269 and #7020 JSON and tuple files, `equivalence`, and a test262
`built-ins/JSON/stringify` slice under `TEST262_COMPILER_PATH=ir`.

## Acceptance

- Tuple-typed values serialise as JSON arrays on both targets, and the 5367 file passes.
- **Code quality:**
  - one new helper, next to its array-literal sibling, sharing that sibling's element push;
  - the guard keys on the compiled representation, with no per-builtin special case;
  - the three tuple-shape predicates become one, or the fold is filed and linked.

Yield on test262: not measured. This is an estimate: few test262 files stringify a TS tuple, so the main win is
real programs that `Promise.all` a literal list.
