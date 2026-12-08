---
id: 7862
title: "Native JSON.stringify refuses every tuple-typed value, including `await Promise.all([a, b])` (standalone too)"
status: done
completed: 2026-12-06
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
related: [1599, 5269, 5367, 7020, 6651, 7869, 7871]
import-cycles-allow:
  - largestSccSize: 704 # 2026-12-06 (#7862): json-stringify-operand.ts is split out of call-namespace-static.ts, which is already in the SCC; it adds no edge between existing files.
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

## Result

Implemented as planned, with five deviations:

1. **Where the predicate lives.** `tupleStructFields` moved to `src/codegen/array/tuple-array-carrier.ts`, the
   tuple-struct module, instead of `src/codegen/index.ts`. That module imports only types, so the move adds no import
   edge and does not grow `index.ts`. The two `assignment.ts` checks and `extern.ts` now use it, and the copies are
   deleted. It answers `[]` for a registered empty tuple, so `extern.ts`'s spread expansion checks
   `tupleFields?.length` to keep its old behaviour.
2. **The compile hint.** Compiling the operand with the codec's `anyref` or `externref` hint already widened the
   tuple to an opaque ref, so the arm never saw the struct. `compileJsonCodecOperand` drops the hint only for
   tuple-typed operands. The type fact therefore picks the hint, and the representation (`tupleStructOf`) decides
   the arm. Every other operand compiles exactly as before.
3. **A new module.** The tuple arm took `call-namespace-static.ts` past its LOC budget (4054 > 4015). Instead of asking
   for an allowance, the `JSON.stringify` operand normalisation moved to the new
   `src/codegen/expressions/json-stringify-operand.ts` (275 lines, so the dispatcher is now 3798). The moved code is:
   - the array-literal and tuple `$ObjVec` builders;
   - the codec literal predicates;
   - `emitJsonCodecValueAsAnyref`.

   The dispatcher's local `unwrapReflectConstructExpr` (17 uses) and the moved code's hand-written unwrap loop are
   folded onto the shared `skipTransparentExpressions`, which also unwraps `satisfies`.
4. **Refuse what the arm cannot read** (review round 1, REQUEST-CHANGES on `4338ec65`). Deleting the guard outright
   turned three former refusals into silently wrong output:
   - `Object.entries(o)[0]` gave `null`, because its compiled value is not a tuple struct;
   - `[number, string?] = [1]` gave `[1,null]`;
   - `[number, ...string[]]` gave `[1,null]`.

   An optional or rest element compiles to a struct of fixed width, so the representation alone cannot tell.
   The fix:
   - The oracle's tuple fact gains `fixedLength`. `oracle.ts` reads it from the tuple target's `elementFlags`
     (every element `Required`); `inhouse-oracle.ts` reads it from the tuple type node.
   - `compileJsonCodecOperand` compiles a tuple-typed operand into a detached body. It takes the arm only when the
     fact is fixed-length all the way down and the compiled value is a tuple struct.
   - Anything else gets a sticky #1599 refusal naming #7862, with nothing left on the stack (#3725).
   - The type says how many slots a value has; the representation says whether the arm can read them. Both are
     required.
5. **Refuse a tuple holding anything the generic codec misreads** (review round 2, REQUEST-CHANGES on `609bbcf1`).
   - **The gap.** The fixed-length check followed only elements that were themselves tuples. A tuple nested inside a
     union, object or array element still serialised wrongly where main refused it. Examples:
     - `[[number, string?] | null, number]` gave `[[1,null],2]`;
     - `[{a: [number, number]}, number]` gave `[{},2]`;
     - `[[number, number][], number]` gave `[[null],2]`.
   - **The rule now (`tupleArmReads`), from review round 3 (REQUEST-CHANGES on `01aaaba5`).**
     - Round 2's denylist accepted every fact kind it did not list. That let a builtin, boxed or bigint element, or an
       `Iterable<tuple>`, through to wrong output where main refused. Examples: `[Date, n]` gave `[null,2]`, a typed
       array gave array form, and `bigint` did not throw.
     - Round 3's allowlist still admitted kinds the tuple struct stores lossily. Round 4 (REQUEST-CHANGES on
       `dd317dcc`) found:
       - `[boolean | undefined, n]` printed `false`;
       - `void` printed `0`;
       - `symbol[]` printed ids.
     - The allowlist, `codecReadsExactly`, now admits only what was shown to match Node:
       - `number`, `string`, `boolean`, `null`, `undefined`;
       - `number`/`string` unions, optionally with `null`;
       - a direct tuple element that passes the same rule.

       Everything else is refused, as main did: `void`, `symbol`, functions, undefinable unions, builtins, objects
       and untyped values.
   - **A consequence.** The TS oracle never fills object shapes, so `[{a: number}, number]` is refused again, as on
     main.
   - **Also changed:**
     - the fact is checked before compiling, so a refused operand is never compiled;
     - the in-house oracle's `factKey` includes `fixedLength`;
     - `oracle.ts` reads the public `ts.TupleType` element flags;
     - the #1599 refusal message, which had three copies, is one helper, `reportJsonProviderRefusal`.
   - **Round 5 (REQUEST-CHANGES on `09935d30`): array elements are refused.** Round 4's allowlist admitted
     `number[]`, `string[]` and `boolean[]` elements by type alone. Two storage bugs that already exist on main then
     became reachable from shapes main refused:
     - holes read back as `0` / `false`: `[new Array<number>(2), 1]` printed `[[0,0],1]`, and
       `[[true, , false], 2]` printed `[[true,false,false],2]`;
     - a `[number, number]` tuple held as a `number[]` element printed `null`.
     An array element is now refused, as on main.
   - **The Proxy exemption is gone on purpose.** Main ran the codec for a tuple-typed value when
     `jsonValueIsProxyShaped` held, and a tuple-typed Proxy printed `{}`. The operand check above replaces the guard,
     so that value is now refused.

**Tests.** `tests/issue-7862-json-stringify-tuple.test.ts` passes 78/78 on both targets:

- mixed, nested, undefined and boolean/null elements; a nullable string, a number-or-string union;
- the empty tuple;
- a tuple inside an array literal;
- indent and function-replacer routes;
- a tuple parameter, checked against Node's output;
- `await Promise.all([...])`, checked for compiling only, because its value is #7869's;
- twenty-seven refusals:
  - an optional element, a rest element, a nested optional element;
  - a tuple-typed value not stored as a tuple;
  - an optional or rest tuple inside a union;
  - an object element; a tuple, optional tuple or entries pair inside an object element;
  - an array of tuples as an element;
  - a Date, Map, typed-array, boxed-string or bigint element, and an `Iterable` of tuples;
  - a `boolean | undefined` element or array, a `void` element, an array of symbols;
  - an array of primitives, a holey number or boolean array, a tuple held as a number or string array.

The value rows fail with main's `call-namespace-static.ts`.

Already wrong on main and not touched here (these values are not tuple-typed at the top level): arrays of tuples,
`{ x: tuple }`, interface fields of tuple type, a non-null `[number, number] | null`. They are filed as their own
issue.

The six remaining hand-written tuple-shape checks are filed as
[#7871](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7871-fold-remaining-tuple-shape-checks).

Two existing rows asserted the refusal and now assert the output:

- `issue-1599-stringify-carriers` "serialises a tuple": 10/10.
- `issue-1599-json-standalone-refuse` now passes 15/15:
  - The tuple rows expect acceptance.
  - The "refused shape emits no `env::JSON_*` import" rows use a dynamic `space` argument, which still refuses on both
    standalone and wasi.
  - Its two "default (JS-host) mode" rows were red on main (red list, `cbeeaf7c`). They asserted that the default
    mode imports `env::JSON_stringify` / `env::JSON_parse`, which #6979 removed. They now assert the current design:
    the shape compiles through the native codec with no JSON host import.
  - Being a changed root file, it must be green to pass the pre-push hook and the queue's root-tests lane.
- Other JSON files keep their main red-list counts, unchanged by this PR:
  - `issue-1599`: 1 red;
  - `issue-1636-json-stringify`: 1 red;
  - `issue-json-stringify-structs`: 8 red.
  `issue-2933` (9/9) and `issue-5269-es2015-builtins-r2` (68/68) stay green.

**#5367 does not go green.** Its file now compiles, but the rows show separate JS-host async defects that have
nothing to do with JSON:

- `Promise.all` results come back `null`;
- p4, which uses an array variable and no tuple, hits a null dereference;
- even the "control" row's await ordering differs from Node (`s7|e7|s8` instead of `s7|s8|e7`).

The lead has been informed. They are not fixed here.

