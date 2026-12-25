---
id: 5269
title: "ES2015 standalone: Function / Error / Symbol / String / JSON / Number built-ins — r2 residual pass"
status: ready
sprint: current
created: 2026-09-01
updated: 2026-12-25
priority: high
horizon: l
feasibility: medium
task_type: conformance
area: codegen
es_edition: ES2015
goal: standalone-mode
requested_by: claude.ai@loopdive.com/fable-es6
related: [5156, 5152, 4207, 4265, 4444]
loc-budget-allow:
  # 2026-09-01 r2 plan: every step below adds NEW emitted-code paths — a
  # reified `Symbol` namespace own-property table, a `Symbol.prototype`
  # `toString`/`@@toPrimitive` body + symbol-receiver write arm, a `$Proxy` arm
  # in the callable ToString cascade, an own `Error.prototype.stack` accessor
  # pair, native SuppressedError/AggregateError constructors, JSON codec
  # `$Proxy`/replacer/ToString(text) lanes, an open-object route for
  # `[Symbol.toPrimitive]` literals, Function.prototype.call/apply/bind bodies,
  # Number/Date reflective format bodies, and the normalize tables. Growth,
  # not refactor; granted for this change-set only.
  - src/codegen/builtin-static-gopd.ts
  - src/codegen/builtin-ctor-own-props.ts
  - src/codegen/builtin-value-read.ts
  - src/codegen/builtin-fn-meta.ts
  - src/codegen/array-object-proto.ts
  - src/codegen/native-proto.ts
  - src/codegen/native-proto-value-read.ts
  - src/codegen/native-proto-own-props.ts
  - src/codegen/object-runtime.ts
  - src/codegen/object-runtime-descriptors.ts
  - src/codegen/object-runtime-prototype.ts
  - src/codegen/object-runtime-own-props.ts
  - src/codegen/expressions/object-get-prototype-of.ts
  - src/codegen/property-access-dispatch.ts
  - src/codegen/expressions/assignment.ts
  - src/codegen/member-set-dispatch.ts
  - src/codegen/callable-any-to-string.ts
  - src/codegen/coercion-engine.ts
  - src/codegen/function-proto-to-string.ts
  - src/codegen/function-proto-has-instance.ts
  - src/codegen/native-dynamic-instanceof.ts
  - src/codegen/reflect-construct-native.ts
  - src/codegen/native-construct.ts
  - src/codegen/expressions/new-builtin-globals.ts
  - src/codegen/expressions/new-super.ts
  - src/codegen/expressions/calls.ts
  - src/codegen/expressions/call-namespace-static.ts
  - src/codegen/expressions/call-builtin-static.ts
  - src/codegen/expressions/builtins.ts
  - src/codegen/json-codec-native.ts
  - src/codegen/json-standalone.ts
  - src/codegen/literals.ts
  - src/codegen/symbol-native.ts
  - src/codegen/symbol-proto-valueof.ts
  - src/codegen/string-ops.ts
  - src/codegen/string-raw.ts
  - src/codegen/string-proto-substring.ts
  - src/codegen/error-props.ts
  - src/codegen/registry/error-types.ts
  - src/codegen/disposable-runtime.ts
  - src/codegen/promise-combinators.ts
  - src/codegen/context/types.ts
  - src/codegen/index.ts
  - scripts/gen-normalize-tables.mjs
  - src/codegen/normalize-tables.ts
  - src/codegen/normalize-native.ts
  - src/codegen/number-proto-format.ts
  - src/codegen/error-stack-accessor.ts
  - src/codegen/symbol-proto-tostring.ts
  # 2026-09-02 (Opus impl, Step J-1 follow-up): +20 lines in the native number
  # formatter, all of them the §21.1.3.5-step-2 no-arg branch and the two
  # dependency-closure comments that explain why it is reachable at all. It
  # REPLACES an admitted approximation ("close enough for no-arg output") with
  # the operation the spec names; the file is a god-file only by length, and the
  # alternative — a second toPrecision emitter elsewhere — is exactly the drift
  # this change removes.
  - src/codegen/number-format-native.ts
coercion-sites-allow:
  # 2026-09-20 (#5269 Symbol(description)): +1 `__any_to_string` consumer in
  # `compileNativeSymbolCall`. The narrow native constructor path preflights
  # the existing object/undefined/Symbol/ToPrimitive/stringifier providers,
  # evaluates and stores one raw description, and rejects Symbol both before
  # and after the canonical `ToPrimitive(input, "string")` provider. It then
  # delegates rendering of that already-obtained non-Symbol primitive to the
  # existing `__any_to_string` helper. Calling `__extern_toString` instead
  # would repeat ToPrimitive and admit a Symbol result; this is provider reuse,
  # not a second hand-rolled coercion matrix.
  - src/codegen/literals.ts
  # 2026-09-02 (Opus impl, Step J-1): the reflective
  # `Number.prototype.toPrecision` body is §21.1.3.5 verbatim, and its two
  # coercions are the SAME helpers the already-native DIRECT arm
  # (`call-receiver-method.ts`) calls — `__unbox_number` for
  # ToNumber(precision) and `number_toString` for the non-finite
  # Number::toString(x) tail. Reusing that substrate is what keeps the two
  # spellings from drifting; routing this one through a different engine
  # would create the second implementation the gate exists to prevent.
  - src/codegen/number-proto-format.ts
  # 2026-09-02 (Opus impl, Step J-1 follow-up): +1 `number_toString` reference,
  # and it REMOVES a coercion rather than adding one. §21.1.3.5 step 2 defines an
  # absent precision as `! ToString(x)`; the no-arg branch used to approximate it
  # with `toExponential(value, NaN)`, which rendered `(123.456).toPrecision()` as
  # "1.234560e+2". Calling `number_toString` IS routing through the single
  # Number::toString this lane already owns — the same helper the reflective body
  # above calls for the identical case — so the two spellings cannot drift. No
  # new ToString/ToNumber matrix is hand-rolled here.
  - src/codegen/number-format-native.ts
func-budget-allow:
  # 2026-09-01: each is a kind-dispatch / arm-ladder function that gains one
  # more arm in the shape its existing arms already have (see the step that
  # names it). Add further entries here, with a dated line, if the gate names
  # another function — never edit scripts/*-baseline.json.
  - src/codegen/builtin-static-gopd.ts::tryEmitStandaloneBuiltinStaticGopd
  - src/codegen/builtin-ctor-own-props.ts::pushBuiltinCtorOwnPropSeed
  - src/codegen/array-object-proto.ts::makeGlue
  - src/codegen/array-object-proto.ts::emitStringProtoMemberBody
  - src/codegen/native-proto.ts::ensureNativeProtoCompanionSeeder
  - src/codegen/expressions/object-get-prototype-of.ts::tryCompileEs5GetPrototypeOfValue
  - src/codegen/object-runtime-prototype.ts::buildObjectPrototypeHelpers
  - src/codegen/callable-any-to-string.ts::fillCallableExternToStringArm
  - src/codegen/reflect-construct-native.ts::fillReflectIsConstructor
  - src/codegen/native-construct.ts::fillNativeConstructDrivers
  - src/codegen/expressions/new-builtin-globals.ts::tryCompileBuiltinGlobalNew
  - src/codegen/expressions/calls.ts::compileCallExpression
  - src/codegen/expressions/call-namespace-static.ts::compileNamespaceStaticCall
  - src/codegen/expressions/builtins.ts::emitDateProtoMemberBody
  - src/codegen/json-codec-native.ts::emitJsonStringifyValue
  - src/codegen/literals.ts::objectLiteralForcesHostPath
  - src/codegen/string-ops.ts::compileNativeStringMethodCall
  # 2026-09-02 (Opus, round-3 review fix R2-4): +30 lines for the array-element
  # LOCKSTEP CALLER of `objectLiteralForcesHostPath`. An array literal whose
  # element is an OPEN object picked a CLOSED `$__anon_N` vec carrier the object
  # does not fit, and the element was silently LOST — `String([g][0])` answered
  # "undefined" and `[g,g].join("-")` answered "-" on base as well as here. The
  # widening lives in this function because that is where the element carrier is
  # chosen; the three sibling lockstep callers (statements/variables.ts,
  # declarations.ts, statements/nested-declarations.ts) are the same one-flag
  # shape for a binding rather than an element.
  - src/codegen/literals.ts::compileArrayLiteral
  # 2026-09-02 (Opus impl, Step G-5): the InternalizeJSONProperty proxy arm
  # gains the §7.2.2 IsArray step-3 recursion — a loop that unwraps a
  # proxy-of-a-proxy to its first non-proxy [[ProxyTarget]] before the
  # array-vs-object classification. Same arm shape, one more unwrap.
  - src/codegen/json-codec-native.ts::emitJsonParseTextReviver
  # 2026-09-02 (Opus impl, Step B-d): `compileAssignment` gains ONE guard
  # line — the `tryEmitSymbolReceiverPropertyWrite` probe — in the same
  # early-arm shape as the `maybeCaptureArrayProtoOverride` arm directly
  # above it; the arm's body lives in its own function.
  - src/codegen/expressions/assignment.ts::compileAssignment
  # 2026-09-02 (Opus impl, Step L): both finalize drivers gain ONE call —
  # `fillErrorStructMessageOwnPropArms`, next to the existing
  # `fillExternGetErrorProps` call they already make. The arm itself lives
  # in registry/error-types.ts.
  - src/codegen/index.ts::generateModule
  - src/codegen/index.ts::generateMultiModule
  # 2026-09-03 (Opus, round-3 review fix R3-2): +14 lines in `resolveWasmType`
  # for the TYPE-LEVEL twin of the `[Symbol.toPrimitive]` open-object gate. The
  # value-side H-1 arm makes such a literal an open `$Object`, so every CONSUMER
  # of the value must carry it as externref; before this the only agreement was
  # three syntactic lockstep callers keyed on the initializer BEING the literal,
  # so an alias / property slot / array element / parameter kept the closed
  # struct TypeScript infers and the open object null-cast into it (measured
  # against merge-base d7f23a80bf: `var v = w; String(v)` answered "null" where
  # base answered "P<string>", `v.x` answered NaN where base answered 41, and at
  # module scope the store trapped "dereferencing a null pointer"). The arm is a
  # one-predicate early return in exactly the shape of the pure-index-signature
  # and foreign-return-fnctor arms immediately above it, and the predicate
  # itself lives in its own file (`to-primitive-open-object.ts`). This is the
  # fix that REPLACES per-spelling callers; adding a fourth one instead is what
  # the review rejected.
  - src/codegen/index.ts::resolveWasmType
---

# #5269 — ES2015 standalone: Function / Error / Symbol / String / JSON / Number built-ins (r2)

## Problem

The 2026-09-01 standalone baseline (loopdive/js2wasm-baselines, compiler sha
`d39779cb`, an ancestor of HEAD) lists 150 failing ES2015 rows across
`built-ins/Symbol/**` (42), `built-ins/Function/**` (35), `built-ins/String/**`
(29), `built-ins/Error/**` + `NativeErrors` + `ThrowTypeError` (~21),
`built-ins/JSON/**` (14), `Date` (6), `Number`/`Boolean`/`isNaN`/`isFinite`,
`AsyncFunction` (2) and `annexB/built-ins/{escape,unescape,String}` (5). Wave
1 (#5156 function/error/symbol/date, #5152 string — both landed via PR #5244)
built the mechanisms (Error-family `dataProps`, per-NativeError prototype
identity, Date `@@toPrimitive`, accessor `@@toPrimitive`, `String.prototype
[Symbol.iterator]`, runtime IsRegExp, astral case mapping); this is the
residual pass over what those waves' "Not attempted / deferred" sections left
open, plus the JSON residue #3176 did not take (its 2026-08-27 slice closed the
seven reviver-abrupt rows only).

**Re-verified on HEAD `c68dea0d2` (2026-09-01)** with
`npx tsx scripts/run-test262-paths.mts .tmp/es2015/builtins-head.txt --standalone`
(150 rows in-process, 15.5 min at load 8–16 on the shared 4-core box; raw
per-row verdicts: `.tmp/es2015/builtins-head-run1.tsv`):

| | pass | fail | compile_error |
|---|---|---|---|
| 150 in-process | **0** (nothing to drop) | 128 | 22 |

Five of the 22 CEs were compile TIMEOUTS under load; re-run alone on a quiet
box: `Function/prototype/name.js` **still times out at 33 s** (a genuine
slow-compile row — see cluster F), `AsyncFunction/is-a-constructor.js` is an
ordinary `fail`; the other three (`derived-return-val-realm`,
`stack/setter-cross-realm`, `Symbol/hasInstance/cross-realm`) are realm rows
and out of scope regardless.

**Target = 150 rows**, split into the per-cluster lists
`.tmp/es2015/builtins-cl-<X>.txt` (they partition the 150 exactly — verified
0 unclustered, 0 duplicates by `.tmp/es2015/builtins-cluster.py`).

Two things changed since the baseline and shape the plan:

1. **The `env::__new_SuppressedError` leak is RE-CLASSIFIED, not gone.**
   Baseline: 2 `host_import_leak` CEs (`NativeErrors/message_property_native_error.js`,
   `Error/prototype/stack/getter-subclass.js`). On HEAD both are RUNTIME
   failures with unrelated messages (`Expected obj[message] to equal
   my-message, actually undefined` / `Cannot access property on null` at the
   `stack` descriptor) — the same runner discrepancy #5267 measured (the runner
   instantiates against the host `env` instead of flagging the leak,
   `standaloneHostImportError`, `tests/test262-runner.ts:3700`). The leak is
   verified with the module's real import list (`imports-of.mts`, Step E-0),
   never with the runner's classification.
2. `Function/prototype/name.js` compiles for 33 s even on a quiet box (the
   runner's per-test budget is 15 s). It is counted in cluster F but the row
   cannot flip until the compile time is fixed (F-4).

Probe tooling: `npx tsx .tmp/probe-one.mts /abs/path/probe.js` (one file
through `runTest262File` on the standalone lane, 120 s budget);
`npx tsx .tmp/es2015/probes5267/imports-of.mts <file.js>` prints the compiled
module's real import list. Repros from this analysis:
`.tmp/es2015/probes5269/p1…p10*.js`, results in
`.tmp/es2015/builtins-probes-run1.txt`:

- `p1` `Symbol.prototype.toString.call(Symbol('66'))` evaluates to a NULL
  externref (the follow-up `String(r)` traps in `__str_concat`) — cluster B.
- `p2` `Function.prototype.call` read as a VALUE and then `.call`ed throws the
  glue refusal `Function.prototype.call is not yet implemented` — cluster M.
- `p3` `Object.getOwnPropertyDescriptor(Error.prototype, 'stack')` → undefined — cluster D.
- `p4` `JSON.stringify(new Proxy({a:1,b:1}, {}))` → `"null"` — cluster G.
- `p5` `Object.getOwnPropertyDescriptor(Symbol, 'iterator')` → the `__get_builtin`
  COMPILE error (the `builtin-static-gopd.ts:359` exclusion) — cluster A1.
- `p6` `Function.prototype.toString.call(new Proxy(function(){}, {}))` ALREADY
  returns a string; `…call(new Proxy({}, {}))` returns without throwing —
  cluster C-2 is the non-callable arm only.
- `p7` `escape({ toString(){throw}, valueOf(){throw}, [Symbol.toPrimitive](){…} })`
  reaches the poisoned `toString` — the literal is a closed struct — cluster H.
- `p8` strict `sym.a = 0` does not throw — cluster B-d.
- `p9` `Number.prototype.toPrecision.call(1, fn)` throws the glue refusal
  (`Number.prototype.toPrecision is not yet implemented`) — cluster J.
- `p10` the `nativeErrors.js` harness shape compiled through `compile(src,
  {target:"standalone"})` — its real import list is Step E-0's before-state
  (recorded in `builtins-probes-run1.txt`).

## Out of scope (owned elsewhere) — `.tmp/es2015/builtins-cl-X*.txt` (64)

| Rows | Owner | Why |
|---|---|---|
| `Date/subclassing.js`, `Error/prototype/stack/getter-foreign-new-target.js`, `bind/instance-construct-newtarget-boundtarget{,-bound}.js`, `bind/get-fn-realm{,-recursive}.js` (6) + `bind/instance-construct-newtarget-self-{new,reflect}.js` (2) — `X1-3371-newtarget` (8) | #3371 (reopened 2026-09-01, blocked on #2046) | the 6 are #3371's exact rows 14/15/30–33 (`call-namespace-static.ts:1620-1627` refusal); the 2 `self-*` rows need the same bound-carrier NewTarget forwarding (§10.4.1.2 step 5, `construct-bound.ts` + `new-target.ts`'s class-id global, which has no arm for a plain-function target) — hand them to #3371's bound-carrier slice, do not build a parallel mechanism |
| `String/prototype/{match,search,split,replace}/cstm-*.js`, `invoke-builtin-{match,search}*.js`, `split/this-value-tostring-error.js`, `split/limit-touint32-error.js` — `X2-5198-string-protocol` (15) | #5198 Slice D (in-progress; PR #5296 merged Slice A on 2026-08-30) | #5198's plan explicitly claims "String symbol-protocol dispatch (15 rows)" — `GetMethod(searchValue, @@match/…)` before the native RegExp fallback; these are exactly those 15 (the `Unsupported dynamic regular expression pattern` / #1474 `replace` refusal signatures). Nothing in this issue's list needs only the protocol dispatch without also being on that list |
| every row whose source calls `$262.createRealm()` — `X3-4274-realm` (39) | #4274 (true realms, ready) / #4634 | `tests/test262-runner.ts:2323 createRealm` returns a global with NO builtins (`realm.global.Symbol` is `undefined`), so `other.Function`, `other.TypeError`, `OSymbol.iterator` … all deref undefined (`Cannot access property on null or undefined at 3xx:44`). No compiler change can pass them; do not edit the runner here |
| `Function/internals/Construct/derived-return-val.js` — `X4-5139-class` (1) | #5139 (class wave) | derived-ctor return TypeError vs ReferenceError |
| `Function/internals/Construct/base-ctor-revoked-proxy.js` — `X5-5140-proxy-revocable` (1) | #5140 (proxy wave) | needs `Proxy.revocable` + [[Construct]] through a revoked proxy |

Also not touched here by rule: `Reflect.set` receiver (#2046), generator
carriers (#680/#2864). No row in the 150 belongs to those.

## Cluster table (HEAD-verified, 150 rows incl. X)

| # | Cluster | Count | Root cause (file:function) | Sample tests |
|---|---|---|---|---|
| G | JSON: Proxy values/replacers refused or mis-serialised; `ToString(text)`; symbol values | 13 | `src/codegen/expressions/call-namespace-static.ts::compileNamespaceStaticCall` JSON arm: the static `isArrayLike` gate (`:2585-2596`) refuses every array-TYPED value that is not a literal (a `new Proxy([], h)` is typed `never[]` → "#1599 not yet supported" CE); the replacer gate (`:2641-2646`) admits only callable / array-LITERAL replacers (Proxy or `{}` → CE); `JSON.parse()` with 0 args misses the `arguments.length >= 1` gate at `:2536` → generic `__get_builtin` CE, and a non-string static arg (`null`, `false`, `1`) hits the refusal at `:2790`; `json-codec-native.ts::emitJsonStringifyValue` (`:137`) has NO `$Proxy` arm (the internalize walk got one in #3176, `:3410-3630`) so `stringify(proxyOfObject)` prints `"null"` and a revoked proxy does not throw; `calls.ts:1900 tryEmitJsonStringifyPrimitive` has no ESSymbolLike arm (`stringify(sym)` → `"null"`); the internalize proxy arm tests the target once, not through a proxy-of-proxy (`revived-proxy.js`) | `JSON/stringify/value-array-proxy.js`, `replacer-array-abrupt.js`, `replacer-wrong-type.js`, `value-object-proxy.js`, `value-symbol.js`, `parse/text-non-string-primitive.js`, `parse/revived-proxy.js` |
| H | An object literal with a `[Symbol.toPrimitive]` computed key compiles to a CLOSED struct the runtime ToPrimitive walker never probes; a symbol-keyed WRITE onto such a struct is dropped | 11 | `src/codegen/literals.ts:1496 _hasRuntimeComputedKey` deliberately `continue`s over well-known-symbol keys, so `objectLiteralForcesHostPath` (`:1690`) keeps the literal on the closed-struct path with an `@@3` FIELD; the #5102 probe in `object-runtime.ts::ensureObjectRuntime` looks up `__box_symbol(3)` on `$Object`s only. The host (open-`$Object`) path already handles METHOD-form well-known keys (`:1220-1256`, `__box_symbol` + `__extern_set`) but the PropertyAssignment branch SKIPS computed keys (`:550-552`). `obj[Symbol.toPrimitive] = fn` on a closed-struct literal is silently dropped (#5156 "new finding 2"; `isNaN/isFinite/toprimitive-valid-result.js`, `Date/toJSON/to-primitive-symbol.js`) | `String/prototype/indexOf/searchstring-tostring-toprimitive.js` (5 indexOf rows), `annexB/built-ins/escape/to-primitive-observe.js` (4 escape/unescape rows), `isNaN/toprimitive-valid-result.js` |
| A1 | The `Symbol` namespace object is not reified: no own well-known-symbol / `for` / `keyFor` / `length` / `name` / `prototype` props, not a global own property | 10 | `src/codegen/builtin-static-gopd.ts:359` returns `false` for `builtinName === "Symbol"` (explicit exclusion: "OPEN own-property universe"); `builtin-ctor-own-props.ts::pushBuiltinCtorOwnPropSeed` (`:178`, seeds `length`/`name`/`prototype` on the #3006 `__builtin_ctor_<Name>` `$Object` carrier — `emitBuiltinConstructorIdentity`, `builtin-static-globals.ts:172`, whose name set includes `"Symbol"` at `:101`) has no Symbol row, so the dynamic `hasOwnProperty(Symbol, 'iterator')` propertyHelper makes answers false (`… should be an own property`). `Symbol/constructor.js` additionally needs `Object.getPrototypeOf(sym)` (B) and the glue `constructor` seed to be that carrier; `species/builtin-getter-name.js` needs the runtime gOPD over `Array`/`Map`/`Promise`/`RegExp` carriers with a DYNAMIC `Symbol.species` key (only the syntactic `gOPD(Array, Symbol.species)` form is synthesised, `builtin-static-gopd.ts:418-460`) | `Symbol/iterator/prop-desc.js`, `Symbol/symbol.js`, `Symbol/species/basic.js`, `Symbol/constructor.js`, `Symbol/species/builtin-getter-name.js` |
| A2 | `Symbol(desc)` / `Symbol.for(key)` description ToString order + abrupt; `Symbol.keyFor(non-symbol)`; `sym()` / `new sym()` | 4 | `literals.ts:2610 compileSymbolCall` coerces the description with a STRING-typed `coerceType` (no OrdinaryToPrimitive: `toString` returning `{}` must fall through to `valueOf` — `desc-to-string.js`); `call-namespace-static.ts:465-500` `Symbol.for` coerces the key to `ref $AnyString` then `ref.as_non_null` — a user `toString` that throws leaves a null and the harness's `Test262Error` closure derefs it (`for/to-string-err.js`, `RuntimeError: dereferencing a null pointer in __closure_66`); `:521-531` `Symbol.keyFor` coerces the arg to i32 with no §20.4.2.6 step-1 Type check (`keyFor/arg-non-symbol.js`); a call on a symbol-typed callee is not rejected (`not-callable.js`) | `Symbol/desc-to-string.js`, `Symbol/for/to-string-err.js`, `Symbol/keyFor/arg-non-symbol.js`, `Symbol/not-callable.js` |
| B1 | Symbol.prototype / symbol-wrapper semantics: gPO(symbol), `@@toStringTag`, reflective `toString` / `@@toPrimitive` bodies, auto-boxing writes, wrapper OrdinaryToPrimitive | 10 | `object-get-prototype-of.ts:281-284 tryCompileEs5GetPrototypeOfValue` has boolean/string/number arms via `ctx.oracle.staticJsTypeOf` but no `"symbol"` arm (→ `null`, then `Object.prototype.toString` refusal in `intrinsic.js`); runtime twin `object-runtime-prototype.ts::buildObjectPrototypeHelpers` (`__getPrototypeOf`, `:346`) has no `$Symbol`-carrier / wrapper arm. `array-object-proto.ts:2458 ensureSymbolNativeProtoGlue` calls `makeGlue(ctx, brand, "Symbol", SYMBOL_PROTO_METHODS)` WITHOUT the `symbolTag` argument (WeakMap passes `"WeakMap"`) so `Symbol.prototype[Symbol.toStringTag]` is undefined; the `makeGlue.emitMemberBody` ladder (`:2160-2200`) has no `Symbol`/`toString` or `Symbol`/`@@3` arm (only #4776's `valueOf`), so the reflective call answers a null externref (p1); `property-access-dispatch.ts:3650` handles only `description` on ESSymbolLike receivers — `Symbol.toPrimitive[Symbol.toPrimitive]` derefs null; symbol-receiver WRITES (`sym.a = 0`, `sym.toString = 0`) reach the generic member-set path and are silently accepted (strict must TypeError, sloppy no-op) | `Symbol/prototype/intrinsic.js`, `Symbol/prototype/Symbol.toStringTag.js`, `Symbol/prototype/toString/toString.js`, `Symbol/auto-boxing-strict.js`, `Symbol/prototype/Symbol.toPrimitive/this-val-symbol.js`, `…/removed-symbol-wrapper-ordinary-toprimitive.js` |
| B2 | `class X extends RegExp {}; X[Symbol.species] === X` | 1 | the inherited `@@species` accessor is answered for gOPD on the ctor (`builtin-static-gopd.ts:418-460`) but an element READ `X[Symbol.species]` on a user class extending a species owner (`SPECIES_OWNER_CTORS`) has no arm → undefined | `Symbol/species/subclassing.js` |
| C | `"" + new Proxy(fn, {})` stringifies to `undefined`; `Function.prototype.toString.call(nonCallableProxy)` does not throw; `isConstructor(Function.prototype.toString)` | 8 | the callable arms of the ToString cascade (`callable-any-to-string.ts:87 fillCallableAnyToStringArm` / `:205 fillCallableExternToStringArm`, `coercion-engine.ts installCompiledClosureToStringArm`) test closure structs only — a `$Proxy` carrier falls to the helper's object arms; `typeof-natives-finalize.ts:120-131` shows `__typeof_function` DOES answer the proxy's callable bit (field 5), so only the ToString arms lack the arm. `function-proto-to-string.ts:60 emitFunctionProtoToStringBody` guards with `__typeof_function` — correct — but the `.call(...)` transfer onto that glue closure never reaches it (cluster M); `not-a-constructor.js` also needs `new Function.prototype.toString()` → TypeError (native glue closures must not be admitted by `fillReflectIsConstructor`'s `constructibleClosureTypeIdxs` and the dynamic-`new` chain must throw, `new-super.ts:3880-3890`) | `Function/prototype/toString/proxy-function-expression.js`, `proxy-class.js`, `proxy-bound-function.js`, `proxy-non-callable-throws.js`, `not-a-constructor.js` |
| D | No own `Error.prototype.stack` accessor: `gOPD(Error.prototype,'stack')` is undefined, every row derefs `.get`/`.set` | 7 | `array-object-proto.ts:333 ERROR_PROTO_METHODS = ["toString"]`; `makeGlue` marks members `"method"`/`"getter"` only — the seeder (`native-proto.ts:622-680`) defines a getter with a NULL setter (`ref.null.extern` + `PROTO_ACCESSOR_DEFINE_FLAGS`, `__defineProperty_accessor(obj,key,get,set,f64 flags)`), so there is no accessor-PAIR kind at all; `builtin-static-gopd.ts` proto-gOPD synthesis has no `stack` arm | `Error/prototype/stack/getter-not-a-constructor.js`, `setter-receiver-is-proxy.js`, `setter-proxy-trap-rejects.js`, `setter-proxy-wrapping-prototype.js`, `getter-subclass.js` |
| E | `new nativeErrors[i]('my-message')` (a reified Error-family ctor CARRIER as callee) constructs an instance with no `message`; the same harness (`nativeErrors.js`) statically references `new/call SuppressedError(...)` and `AggregateError(...)`, which lower to `env::__new_SuppressedError` / `__new_AggregateError` host imports | 1 (+ prerequisite for D's `getter-subclass.js`) | dynamic `new` on a brand-marked `$Object` ctor carrier (#4120 `OBJ_FLAG_CONSTRUCTOR`, `builtin-callable-brand.ts:140-180` reads `$Object` field 4) reaches `native-construct.ts::fillNativeConstructDrivers` (`:248+`), whose only carrier-specific arm is `$Proxy` (`__proxy_construct_dispatch`); the carrier is then treated as an ordinary function → `__object_create(Get(callee,"prototype"))` and NO Error-family body runs, so `message` is never installed. Static `new TypeError(m)` is native (`new-builtin-globals.ts:1013-1024` → `registry/error-types.ts:158 emitWasiErrorConstructor` → in-module `__new_<Name>` building a `$Error_struct`); `new SuppressedError(...)` (`new-builtin-globals.ts:1169-1200`) and the call form (`calls.ts:7874-7897`) have no `noJsHost` arm and `ensureLateImport` the host ctor — `p10` measured `["function:env::__new_SuppressedError"]` on HEAD (AggregateError does not leak) | `NativeErrors/message_property_native_error.js` |
| F | Function reflective metadata: `Function.prototype.name` data prop, `@@hasInstance` descriptor (`w:false,c:false`, name `"[Symbol.hasInstance]"`), `isConstructor(Function)`; plus the 33 s compile of `name.js` | 4 | `makeGlue` (`array-object-proto.ts:2090-2115`) seeds `dataProps` for the Error family only, and `dataProps` carries string values with the METHOD flags (`PROTO_METHOD_DEFINE_FLAGS = 0xbd`, writable) — `Function.prototype.name` must be `""` with `writable:false`; `FUNCTION_PROTO_HAS_INSTANCE_MEMBER = "@@hasInstance"` (`function-proto-has-instance.ts:23`) is a NAMED sentinel, so `seededNativeProtoSymbolMembersByBrand` (`native-proto.ts:497`, `Number.isInteger(id)` filter) drops it → `hasOwnProperty(Function.prototype, Symbol.hasInstance)` is false and `nativeProtoMemberDisplayName` (`:800`) cannot name it `[Symbol.hasInstance]`; `fillReflectIsConstructor` (`reflect-construct-native.ts:214-270`) admits closures, TA ctors, proxies and brand-marked ctor carriers — `Function` as a value is not routed through `emitBuiltinConstructorIdentity` at the isConstructor probe (HEAD: `isConstructor(Function)` false) | `Function/prototype/name.js` (timeout), `Function/prototype/Symbol.hasInstance/prop-desc.js`, `…/name.js`, `Function/is-a-constructor.js` |
| M | `Function.prototype.call` / `apply` / `bind` as reflective VALUES are refusal bodies; OrdinaryHasInstance does not use the proxy/accessor-aware reads | 3 | `makeGlue.emitMemberBody` (`array-object-proto.ts:2160-2200`): `Function` brand answers only `toString` and `@@hasInstance`, everything else → `emitProtoMemberBodyRefusal` (`native-proto.ts:956` message "`Function.prototype.call is not yet implemented`", p2). `function-proto-has-instance.ts:49 emitFunctionProtoHasInstanceBody` → `native-dynamic-instanceof.ts:249 ensureNativeDynamicInstanceOf`: its chain walk reads `$Object` field 4 / `$NativeProto` brand directly (`:455`, `:651`) instead of the proxy-aware `__getPrototypeOf`, and `Get(C,"prototype")` (`:322-363`, `__extern_get`) does not propagate a throwing accessor for a closure receiver | `Function/prototype/Symbol.hasInstance/this-val-not-callable.js`, `value-get-prototype-of-err.js`, `this-val-poisoned-prototype.js` |
| I | String residue from #5152: `String.raw` accessor snapshot (3), reflective `substr` (1), real NFC/NFD/NFKC/NFKD (3) | 7 | `call-builtin-static.ts:805-825` routes the template through `materializeStructAsDynamicObject` (a value SNAPSHOT — accessors installed by `Object.defineProperty`/getter literals on `raw` are lost; `string-raw.ts` header shows the helper itself is accessor-aware via `__extern_get`); `emitStringProtoMemberBody` (`array-object-proto.ts:1005-1060`) has `substring`/`slice` arms (`string-proto-substring.ts`) but no `substr` → refusal TypeError instead of the receiver's throwing `toString`; `string-ops.ts:3630-3700` normalize arm validates the form but the transform is the identity ("wave 2 of #5152") | `String/raw/template-length-throws.js`, `String/raw/nextkey-is-symbol-throws.js`, `annexB/built-ins/String/prototype/substr/this-to-str-err.js`, `String/prototype/normalize/return-normalized-string.js` |
| J | Reflective `Number.prototype.toPrecision` and `Date.prototype.toJSON` are refusals | 3 | `makeGlue` ladder: `Number` answers only `valueOf` (`emitBoxedProtoValueOfBody`), so `toPrecision.call(1, fn)` throws the refusal TypeError before ToNumber→NaN→RangeError (the DIRECT-call arm `call-receiver-method.ts:2833-2900` does it right via `number_toPrecision(f64,f64)`, `number-format-native.ts:896`); `expressions/builtins.ts:1698 emitDateProtoMemberBody` answers getters only (`DIRECT_TS_GETTERS`/`CIVIL_GETTERS`), `toJSON` → null → refusal (`Date.prototype.toJSON is not yet implemented`), the direct-call `toJSON` lowering lives at `:2731-2830` | `Number/prototype/toPrecision/precision-cannot-be-coerced-to-a-number-in-range.js`, `Date/prototype/toJSON/to-object.js`, `…/to-primitive-symbol.js` |
| L | `new Error(msg).hasOwnProperty("message")` is false | 1 | error instances are `$Error_struct`s whose `message` is a struct FIELD, not a `$props` entry (`error-props.ts` header); `Object.prototype.hasOwnProperty` has no `$Error_struct` arm for the intrinsic `message` field — `carrier-bag-hasown.ts` records why `__hasOwnProperty` must not be widened generally (#4017's 684-pass blast radius), so the arm must be narrow | `Error/message_property.js` |
| K | `%AsyncFunction%` intrinsic (`(async function(){}).constructor`) | 2 | `.constructor` on an async closure value is undefined; no `%AsyncFunction%` ctor carrier, no `%AsyncFunction.prototype%` glue with `@@toStringTag "AsyncFunction"`; `isConstructor(AsyncFunction)` false | `AsyncFunction/is-a-constructor.js`, `AsyncFunction/AsyncFunctionPrototype-to-string.js` |
| X | out of scope (table above) | 64 | | |

## Implementation Plan

Ordered by yield and dependency; each step independently shippable. After each
step re-run its list(s) with
`npx tsx scripts/run-test262-paths.mts .tmp/es2015/builtins-cl-<X>.txt --standalone`
and the controls list. Type queries go through `ctx.oracle` (oracle-ratchet
gate; `staticJsTypeOf`, `declaredNameOf`, `variableInitializerOf`,
`signatureOf` already exist); every instruction template minted FRESH per arm
(#2169b/#1058 — a shared `Instr[]` aliased into two branches is remapped twice
and the stack-balance repair fails the whole compile); reserve-then-fill
funcIdx discipline (#1719/#2043) for anything filled at finalize; `ensureLateImport`
+ `flushLateImportShifts` before baking any funcIdx into `fctx.body`.

### Step G — JSON residue (13) — `builtins-cl-G-json.txt`

All in `src/codegen/expressions/call-namespace-static.ts::compileNamespaceStaticCall`
(JSON arm, `:2472-2830`) and `src/codegen/json-codec-native.ts`.

**G-1 `JSON.parse` ToString(text) (1: `parse/text-non-string-primitive.js`).**
The `(method === "stringify" || method === "parse") && expr.arguments.length >= 1`
gate (`:2536`) drops `JSON.parse()` to the generic `__get_builtin` CE; the
`isStringOrAny` check (`:2717-2722`) sends a `null`/`boolean`/`number`-typed
arg to the refusal (`:2790`). Under `useNativeJsonProvider`: (a) 0 args → push
the `"undefined"` string constant (`stringConstantExternrefInstrs`) and call
`__json_parse_text` (its SyntaxError on `undefined` text is the expected
throw — verify it is a catchable `SyntaxError` instance, not a trap); (b) a
non-string static arg → `emitArgAsNativeString` (`string-ops.ts:463`, the
§7.1.17 ToString with the Symbol TypeError) → `extern.convert_any` → the same
call. Keep the string/any route byte-identical.

**G-2 stringify: admit Proxy / dynamic array-typed values (5:
`value-array-proxy.js`, `value-array-proxy-revoked.js`, `value-array-abrupt.js`,
`value-object-proxy.js`, `value-object-proxy-revoked.js`).** The `isArrayLike`
refusal (`:2585-2596`) exists because a CLOSED typed vec (`number[]`) is not a
`$ObjVec`. Narrow it: a value whose expression (after `unwrapReflectConstructExpr`)
is `new Proxy(...)`, or an identifier whose `ctx.oracle.variableInitializerOf`
is `new Proxy(...)` (the pattern `object-get-prototype-of.ts:296-300` uses),
skips the array-typed refusal and goes to `emitJsonCodecValueAsAnyref` (`:296`).
Then add a `$Proxy` arm to the stringify walker (`emitJsonStringifyValue`,
`:137+`; the value-classification switch that already has `$Object`/`$ObjVec`/
boxed-primitive arms): copy the internalize walk's `proxyObjectArm` /
`proxyArrayArm` shape (`:3462-3630`: `L_PROXY_TARGET` read, IsArray through
the target's `$ObjVec`/`$__vec_base` test, `ownKeys` snapshot via the Proxy
front guards, per-key `__extern_get` so `get` traps run and abrupt completions
propagate) for SerializeJSONObject/Array; a revoked proxy (`[[ProxyHandler]]`
null — the same guard the internalize arm uses) → TypeError. `value-array-abrupt.js`
needs the `length` Get to go through the trap (the arm's `ToLength(Get(proxy,"length"))`
line at `:3546` is the template). IsArray must loop through proxy-of-proxy
targets (also fixes **G-5**).

**G-3 replacer classification at runtime (5: `replacer-array-abrupt.js`,
`replacer-array-proxy.js`, `replacer-array-proxy-revoked.js`,
`replacer-array-wrong-type.js`, `replacer-wrong-type.js`).** Replace the
`replacerCallable || isArrayLiteral` gate (`:2641-2646`) with: array LITERAL →
today's `emitJsonReplacerAllowList` fast path (unchanged); anything else
non-nullish → compile to externref and pass it as the `replacer` operand of
`__json_stringify_root_replacer(v, gap, replacer, allowList)`
(`json-codec-native.ts:1179-1200`); inside that root add a classifier
prologue: `__typeof_function(replacer)` → function replacer (existing path);
else IsArray (incl. through `$Proxy` targets — the same test as G-2) → build
the allowList at runtime per §25.5.2 step 4.b: `LengthOfArrayLike` via
`__extern_length` (a throwing `length` getter propagates —
`replacer-array-abrupt.js`), then for each `k` `Get(replacer, k)` through the
Proxy front guard; keep String/Number primitives and String/Number WRAPPER
objects (`WRAPPER_PRIMITIVE_KEY` slot, `object-runtime.ts`) as `ToString`,
skip everything else (`replacer-array-wrong-type.js`); else (a plain object,
`new String('str')`, `new Number(6.1)`) → ignore the replacer entirely
(`replacer-wrong-type.js`). Revoked proxy → TypeError.

**G-4 symbol values (1: `value-symbol.js`).** `calls.ts:1900
tryEmitJsonStringifyPrimitive`: add `ts.TypeFlags.ESSymbolLike` → `emitUndefined`
(`JSON.stringify(sym) === undefined`). In the codec's array/object element
serialisation the "value serialises to undefined" channel (the comment at
`json-codec-native.ts:36`/`:132`/`:1103` already names symbols) must recognise
the `$Symbol` carrier (`ctx.symbolTypeIdx`, `ensureSymbolCarrier`) → `null`
inside arrays, skipped as a property; symbol-KEYED entries are skipped by the
key walk (verify with the `obj[sym] = 1` assertion).

**G-5 `parse/revived-proxy.js` (1).** In the internalize proxy arm
(`:3410-3630`) unwrap `[[ProxyTarget]]` in a loop before the `$ObjVec` test so
a proxy whose target is itself a proxy of an array is classified as an array
(§7.2.2 IsArray step 3 recursion); the `visitedOther` assertion is the
object-vs-array walk choice.

Edge cases: keep `tryEmitJsonStringifyStatic`'s literal fold untouched; the
`gap` handling is orthogonal (all 13 rows use compact output); never route a
closed typed vec to the codec (G-2 is expression-shape-narrow on purpose).

### Step H — `[Symbol.toPrimitive]` object literals take the open-object path; symbol-keyed writes onto closed literals (11) — `builtins-cl-H-closed-literal-toprimitive.txt`

**H-1.** In `src/codegen/literals.ts::objectLiteralForcesHostPath` (`:1690`)
add one disjunct: the literal has a computed key that resolves to well-known
symbol id **3** (`Symbol.toPrimitive`, `getWellKnownSymbolId`) — property OR
method form. Do NOT widen to every well-known symbol: `_hasRuntimeComputedKey`
(`:1496`) keeps `[Symbol.iterator]()` literals closed on purpose and the
iterator OBJ arm reads that `@@1` field; `toPrimitive` is the one id whose
only consumer is the runtime `__to_primitive` probe (`object-runtime.ts`,
#5102, keyed `__box_symbol(3)`). Then make the host-path builder handle the
PropertyAssignment spelling: `compileObjectLiteralAsExternref` (`:473`)'s data
branch (`:550-552`) skips computed keys — add the `wellKnownSymId` branch the
METHOD branch already has (`:1220-1256`: `__box_symbol(id)` key +
`__extern_set`; `emitObjectLiteralMethodFn` for methods, the ordinary
`compileExpression(initializer, externref)` for a `function () {}` value).
`#4616`'s lockstep rule applies: the variable-declaration LOCAL TYPING
(`statements/variables.ts`) must make the identical decision — it consults
`objectLiteralForcesHostPath`, so extending that predicate is the single
edit; grep its other callers and confirm none pre-filters computed keys.

**H-2 symbol-keyed WRITE onto a closed literal (`isNaN/isFinite/toprimitive-valid-result.js`,
`Date/toJSON/to-primitive-symbol.js`).** Pre-scan pattern
(`native-ordinary-instanceof.ts:156 moduleInstallsCallableHasInstance` is the
template): if the module contains `<ident>[Symbol.toPrimitive] = …` where
`<ident>` is a `var`/`let`/`const` whose initializer is an object literal,
that literal also forces the host path (so the later `__extern_set` with a
`__box_symbol(3)` key lands in the open `$Object`). Verify with `p7` (third
assertion). Alternative if the pre-scan is refused by the reviewer: make the
symbol-keyed element-assignment path on a struct receiver migrate the struct
to its `$Object` twin (the #3468 closure-bag pattern) — costlier; prefer the
pre-scan.

Edge cases: `escape(obj)` / `unescape(obj)` (`annexb-escape-call.ts:41-90`)
coerce through `deps.toString` = the runtime ToString walker → after H-1 the
`@@toPrimitive` method is found; `to-primitive-err.js` expects a TypeError
when `@@toPrimitive` returns an object — the #5102 probe already throws for a
non-primitive result (verify, `indexOf/position-tointeger-errors.js` covers
the Symbol-result TypeError). `indexOf/searchstring-tostring-wrapped-values.js`
also asserts `Object("foo")` unboxing — passes once the literal reaches the
walker (measured in #5152 D: the walker handles wrappers). Controls:
`.tmp/es2015/builtins-controls.txt` rows `isNaN/toprimitive-get-abrupt.js`,
`indexOf/position-tointeger-wrapped-values.js` (the non-literal spellings).

### Step A — reify the `Symbol` namespace (A1 10 + A2 4) — `builtins-cl-A1-symbol-namespace.txt`, `builtins-cl-A2-symbol-arg-coercion.txt`

**A-1 own-property seed.** `src/codegen/builtin-ctor-own-props.ts::pushBuiltinCtorOwnPropSeed`
(`:178`; called from `emitBuiltinConstructorIdentity`,
`builtin-static-globals.ts:219`/`:543`) — add a `Symbol` table seeded onto the
`__builtin_ctor_Symbol` `$Object` carrier: the 12 well-known symbols as DATA
props `{writable:false, enumerable:false, configurable:false}` whose value is
`__box_symbol(<id>)` (ids from `builtin-value-read.ts:160-175`; the carrier
value must be `===` to what `Symbol.iterator` reads — the static read yields
an i32 id (`:411`) that boxes to the interned `$Symbol` carrier, so identity
holds); `for`/`keyFor` as builtin-fn singletons over `__symbol_for_native` /
`__symbol_keyfor_native` (`symbol-native.ts:546 ensureSymbolRegistry`) wrapped
in the lifted-closure ABI (`ensureStandaloneBuiltinStaticMethodClosure`,
`builtin-value-read.ts`, the `Math.*`/`Reflect.*` pattern) with `length` 1,
names `"for"`/`"keyFor"`; `length` 0 / `name` `"Symbol"` (the module's
existing §17 rows); `prototype` = the Symbol glue singleton
(`emitLazyNativeProtoGet(ctx, fctx, ensureSymbolNativeProtoGlue(ctx))`),
`{w:false, e:false, c:false}`.

**A-2 static gOPD.** `builtin-static-gopd.ts::tryEmitStandaloneBuiltinStaticGopd`:
delete `"Symbol"` from the `:359` exclusion and add a Symbol arm answering the
same table statically (the `MATH_CONSTANT_VALUES`/`NUMBER_CONSTANT_VALUES`
shape at `:328` for the data rows; the species singleton shape at `:418-460`
for the function rows). `verifyProperty` also WRITES (`Symbol.iterator = x`
must not stick — non-writable) and DELETES (must fail — non-configurable):
both are answered by the `$Object` runtime once the carrier holds the
attributes (the module header's probe evidence), provided the static member
READ `Symbol.iterator` is not folded when the module also WRITES it — keep the
fold (it is spec-correct: the write never sticks).

**A-3 `Symbol/symbol.js`** (`verifyProperty(this, "Symbol", …)` — GLOBAL own
property): the realm-global object descriptor path (`tryEmitRealmGlobalMember…`,
`calls.ts` #4491/#4500) must list `Symbol` among the global's own DATA props
`{w:true, e:false, c:true}` with the carrier as value — mirror whatever answers
`verifyProperty(this, "Array", …)` on HEAD (check `runtime-eval-intrinsic-own-props.ts`
/ `standalone-global-functions.ts:49-60` for the global-own-prop table).

**A-4 `Symbol/constructor.js`.** Needs B-a (gPO(symbol)) and the glue's
`constructor` seed (`native-proto.ts:618 pushCompanionConstructorSeed`) to
resolve to the SAME `__builtin_ctor_Symbol` carrier — it already uses
`emitBuiltinConstructorIdentity` for other brands; confirm Symbol is not
excluded there.

**A-5 `species/builtin-getter-name.js`.** Runtime gOPD over `Array`/`Map`/
`Promise`/`RegExp` ctor carriers with a dynamic `Symbol.species` key: seed the
`@@species` ACCESSOR entry (`__defineProperty_accessor`, getter =
`ensureStandaloneSpeciesGetterClosure` singleton, `builtin-fn-meta.ts:410`,
already named `"get [Symbol.species]"` via `nativeClosureMeta`) into
`pushBuiltinCtorOwnPropSeed` for `SPECIES_OWNER_CTORS`; the dynamic
`__getOwnPropertyDescriptor` then answers it like any accessor entry.

**A-6 arg coercion (A2).**
- `literals.ts:2610 compileSymbolCall` (standalone branch `:2660-2700`):
  replace the STRING-typed `coerceType` of the description with the runtime
  ToString walker (`emitArgAsNativeString`, `string-ops.ts:463`) so
  OrdinaryToPrimitive runs `toString` THEN `valueOf` when `toString` returns
  an object (`desc-to-string.js` counts `'toStringvalueOf'`), and a Symbol
  description still throws (#3481 arm kept).
- `call-namespace-static.ts:465-500` `Symbol.for`: same walker before
  `ref.as_non_null`; an abrupt `toString` must propagate as the user's
  exception (today the null is derefed later — `for/to-string-err.js`).
- `:521-531` `Symbol.keyFor`: when `ctx.oracle.staticJsTypeOf(arg) !== "symbol"`
  emit a runtime `ref.test ctx.symbolTypeIdx` on the externref arg (box the
  static i32 case as today) and `buildThrowJsErrorInstrs(TypeError)` otherwise
  (`keyFor/arg-non-symbol.js` covers null/undefined/string/number/boolean/object).
- `not-callable.js`: a call whose callee is `symbol`-typed (`staticJsTypeOf`)
  or a `$Symbol` carrier at runtime → TypeError "is not a function" — the
  static case in `calls.ts::compileCallExpression`'s callee classification
  (before the `__apply_closure` arm at `:8100`), the dynamic case in
  `__apply_closure`'s front guard (`object-runtime.ts:7378 fillApplyClosure`);
  `new sym()` → the `new-super.ts:3880-3890` TypeError arm already covers a
  non-constructible runtime value (verify).

### Step B — Symbol.prototype / wrapper semantics (B1 10 + B2 1) — `builtins-cl-B1-symbol-prototype-wrapper.txt`, `builtins-cl-B2-species-subclass.txt`

**B-a gPO(symbol).** `object-get-prototype-of.ts::tryCompileEs5GetPrototypeOfValue`
(`:281-284`): add `if (staticType === "symbol") return emitEs5IntrinsicPrototype(ctx, fctx, expr, "Symbol")`
(`emitEs5IntrinsicPrototype`, `:140`, resolves through
`tryEnsureNativeProtoBrand` — confirm "Symbol" is accepted; it is a registered
brand via `ensureSymbolNativeProtoGlue`). Runtime twin in
`object-runtime-prototype.ts::buildObjectPrototypeHelpers` (`__getPrototypeOf`,
`:346`): `ref.test ctx.symbolTypeIdx` → the Symbol glue singleton; a `$Object`
whose `WRAPPER_PRIMITIVE_KEY` internal slot holds a `$Symbol` → same (the
`symbol-proto-valueof.ts` header describes that slot).

**B-b `@@toStringTag`.** `array-object-proto.ts:2458`: `makeGlue(ctx, brand, "Symbol", SYMBOL_PROTO_METHODS, "Symbol")`
— the tag seeder (`native-proto.ts:704-718`, `PROTO_SYMBOL_TAG_DEFINE_FLAGS`
= `{w:false,e:false,c:true}`) and `seededNativeProtoSymbolTagsByBrand` do the
rest (`Symbol.prototype.Symbol.toStringTag.js` verifies exactly those bits).

**B-c reflective bodies.** New `src/codegen/symbol-proto-tostring.ts` next to
`symbol-proto-valueof.ts` (#4776): `emitSymbolProtoToStringBody` =
thisSymbolValue prologue (copy `emitSymbolProtoValueOfBody`'s carrier/wrapper
arms + TypeError) → read the `$Symbol` id field → `emitSymbolToString`
(`symbol-native.ts:990`, SymbolDescriptiveString) → externref. Same module:
`emitSymbolProtoToPrimitiveBody` for member `@@3` (thisSymbolValue → return
the carrier; hint argument ignored). Wire both into `makeGlue.emitMemberBody`
(`array-object-proto.ts:2160-2200`) as `name === "Symbol" && member === "toString"` /
`member === "@@3"` arms BEFORE the wrapper-brand arms (`isWrapperBrandName`
does not include Symbol, so the ladder currently falls to the refusal; p1 shows
the `.call` transfer then yields a null — see M-1 for why the refusal did not
even surface).

**B-d symbol receivers.** `property-access-dispatch.ts:3650`: generalise the
ESSymbolLike-receiver arm from `description` only to any member: box the i32
id to the `$Symbol` carrier (`__box_symbol`) and read through the Symbol glue
(`emitLazyNativeProtoGet` + `__extern_get`), so `Symbol.toPrimitive[Symbol.toPrimitive]`
resolves the `@@3` closure and `sym.toString` the `toString` closure. WRITES:
in `expressions/assignment.ts` (the property-assignment entry that picks
`__extern_set_strict` vs `__extern_set` from `isStrictContext`, cited in
`object-runtime-strict-set.ts`'s header) add a receiver check
`ctx.oracle.staticJsTypeOf(target.expression) === "symbol"`: strict → evaluate
RHS, `buildThrowJsErrorInstrs(ctx, "TypeError", "Cannot create property on symbol")`;
sloppy → evaluate RHS, drop, result = RHS (`auto-boxing-non-strict.js` then
reads `sym.a` → undefined through B-d's read arm). Element-access spellings
(`sym['a'+'b']`, `sym[62]`) go through the same entry — verify all three
`auto-boxing-strict.js` shapes.

**B-e wrapper OrdinaryToPrimitive (2, attempt LAST: `removed-…`/`redefined-symbol-wrapper-ordinary-toprimitive.js`).**
Needs (i) `delete Symbol.prototype[Symbol.toPrimitive]` and `Object.defineProperty(Symbol.prototype, Symbol.toPrimitive, …)`
to mutate the companion entry (`@@3` is seeded with `PROTO_SYMBOL_TAG_DEFINE_FLAGS`,
configurable — `redefined-…` currently fails with "Cannot assign to read only
property of a non-configurable property", so the define/delete path is
reading a different, non-configurable answer: chase the `symbol-keyed` own-prop
ladder in `native-proto-own-props.ts`), and (ii) `Object(sym) == 123` to run
`__to_primitive` on the WRAPPER through `Symbol.prototype`'s live `@@3` /
`valueOf` accessor entries rather than the static carrier fast path. Report
unflipped rows with their residual error in the PR body.

**B2 `species/subclassing.js`.** Element read `X[Symbol.species]` where `X` is
a class whose heritage chain reaches a `SPECIES_OWNER_CTORS` builtin: in
`property-access-dispatch.ts`'s well-known-symbol element-read arm return the
receiver (the inherited getter returns `this`); 1 row, do after B-a..d.

### Step C — Proxy in the callable ToString cascade; non-constructible native closures (8) — `builtins-cl-C-proxy-tostring.txt`

**C-1.** `callable-any-to-string.ts::fillCallableExternToStringArm` (`:205`,
the externref-side arm prepended to `__extern_toString`) and its any-side
twin (`:87`): add a `$Proxy` arm — `ref.test proxyTypeIdx` (`ctx.objectRuntimeTypes.proxyTypeIdx`)
→ read the callable bit (field 5, the exact read `typeof-natives-finalize.ts:120-131`
does) → callable → `NATIVE_FUNCTION_SOURCE` (`callable-to-string.ts`, the
#4492 constant); not callable → fall through to the object arms
(`[object Object]`). Covers the 6 `proxy-*.js` rows (`assertNativeFunction`
uses `"" + fn`, `nativeFunctionMatcher.js:213`).

**C-2 `proxy-non-callable-throws.js`.** `p6` shows the `.call` transfer DOES
reach a body for a callable proxy (a string comes back) but
`Function.prototype.toString.call(new Proxy({}, {}))` returns instead of
throwing. Trace the `.call` arm in `calls.ts::compileCallExpression`
(`:8037+`) for a `Function.prototype.toString` callee: one of the arms that
run before the generic `__apply_closure` route (`tryBorrowedPrototypeNullishThisThrow`,
`tryBorrowedPrototypeBrandThisThrow`, `reshapeSloppyPrimitiveThisArg`, or a
static NativeFunction fold in `callable-to-string.ts`) answers the constant
for ANY object receiver; make the non-closure/non-proxy-callable case reach
`emitFunctionProtoToStringBody`'s `__typeof_function` guard (which already
reads the proxy callable bit) so it throws.

**C-3 `not-a-constructor.js`.** (i) `fillReflectIsConstructor`
(`reflect-construct-native.ts:214`): `ctx.constructibleClosureTypeIdxs` is
populated from `function-instance-meta.ts:227` for USER function shapes;
confirm native glue closure struct types (`ensureStandaloneNativeMethodClosure`,
`native-proto.ts:826`) are never added — if they are, exclude them; (ii)
`new Function.prototype.toString()` → the dynamic-`new` chain must throw:
`new-super.ts:3880-3890` (`noJsHost && useRuntimeArgv`) does; the
`!useRuntimeArgv` arm (`:3870`) routes to the TA ctor probe and otherwise
returns NULL — make its decline throw the same TypeError when the runtime
value is a native closure (`ref.test` the glue closure type before the TA
probe).

### Step E — native construction through a reified Error ctor carrier; close the SuppressedError / AggregateError host imports (1 + prerequisite) — `builtins-cl-E-suppressederror-leak.txt`

**E-0 (measured 2026-09-01 — the leak is NOT gone).**
`npx tsx .tmp/es2015/probes5267/imports-of.mts .tmp/es2015/probes5269/p10-nativeerrors-harness-shape.js`
— the `nativeErrors.js` harness shape (`typeof SuppressedError !== 'undefined'`
guard + `new SuppressedError(...)`/`SuppressedError(...)` + the AggregateError
twins) compiles on HEAD with `success: true` and
`module imports: ["function:env::__new_SuppressedError"]` (`result.imports`
carries it with `intent.type === "builtin"`, paramCount 4). **`AggregateError`
does NOT leak** — its `new`/call forms already resolve natively for this
shape, so E-2 is SuppressedError only. Require `[]` after.

**E-1 dynamic `new` on a brand-marked Error-family ctor carrier.**
`native-construct.ts::fillNativeConstructDrivers` (`:248+`): before the
ordinary `__object_create(Get(callee,"prototype"))` path add an arm gated by
`buildBuiltinConstructorTestArm` (`builtin-callable-brand.ts:215`, reads
`$Object` field 4 `OBJ_FLAG_CONSTRUCTOR`) that dispatches on the carrier's
builtin NAME (the seeded `name` own prop, or better a brand id stored beside
the flag — check what `pushBuiltinCtorOwnPropSeed` records) to the in-module
`__new_<Name>` constructors that `emitWasiErrorConstructor`
(`registry/error-types.ts:158`) registers for the 7 Error-family names —
`message` then lands in the `$Error_struct` exactly as the static
`new TypeError(m)` path does (`new-builtin-globals.ts:1013-1024`). Non-Error
brands keep today's ordinary path. This is the `message_property_native_error.js`
row and also what `getter-subclass.js` (`class extends Ctor` over the carrier
array) needs after D.

**E-2 SuppressedError natively under `noJsHost(ctx)`.**
`new-builtin-globals.ts:1169-1200` (new form) and `calls.ts:7874-7897` (call
form): instead of `ensureLateImport("__new_SuppressedError"…)`, call a
defined func minted from the dispose driver's existing template — extract
`disposable-runtime.ts:566-603 buildSuppressedError` (`$Error_struct` with
`BUILTIN_TYPE_TAGS.SuppressedError`, `error`/`suppressed` on `$props`,
message string) into `ensureNativeSuppressedErrorCtor(ctx): funcIdx` taking
`(error, suppressed, message, options)` externrefs (message via the same
`_errorMessageToString` decode the Error family uses; `options.cause` via
`__error_prop_set`). Register the name in the E-1 brand dispatch so
`new allErrorConstructors[i](...)` works too. `typeof SuppressedError` must
stay `"function"` (the extern-class registration `extern-declarations.ts:238`
already makes the identifier a known global). Do NOT touch the AggregateError
arms (`:1102-1160`) — E-0 measured no leak there; if a later shape leaks
`__new_AggregateError`, `promise-combinators.ts:462
__combinator_new_aggregate_error(errorsVec)` is the native builder to reuse.

### Step D — own `Error.prototype.stack` accessor pair (7) — `builtins-cl-D-error-stack-accessor.txt`

**D-1 accessor-PAIR glue kind.** `native-proto.ts` `NativeProtoBuiltinGlue`
(`:145-200`): add `accessorProps?: ReadonlyArray<{ key: string; get: string; set: string }>`
(member names for two closures) and seed them in
`ensureNativeProtoCompanionSeeder` (`:560`, next to the `dataProps` loop at
`:687`) with `__defineProperty_accessor(obj, key, get, set, PROTO_ACCESSOR_DEFINE_FLAGS)`
— the getter-kind seeding at `:660-670` is the template, with a REAL setter
singleton instead of `ref.null.extern`. Register on the Error glue
(`array-object-proto.ts:2352`, `makeGlue(...)` for `"Error"` — the NativeError
glues inherit; `stack` is own on `%Error.prototype%` only):
`accessorProps: [{ key: "stack", get: "get stack", set: "set stack" }]`, the
closures minted through `ensureStandaloneNativeMethodClosure(ctx, brand, member, kind)`
(`native-proto.ts:826`) with `nativeClosureMeta` names `"get stack"` /
`"set stack"`, lengths 0 / 1, and `refusalBodyFallback: false` (bodies below).
`seededNativeProtoOwnMembersByBrand` (`:452`) must list `stack` so
`hasOwnProperty`/`delete` observe the companion entry.

**D-2 bodies** (new `src/codegen/error-stack-accessor.ts`, ABI: local 0 self,
1 `this`, 2 first arg):
- getter (§B.? error-stack-accessor proposal, the tests' `info`): `this` not an
  Object → TypeError; `ref.test` the `$Error_struct` type (`error-props.ts`'s
  carrier — `IS_ERROR_PROP_CARRIER` helper) → return a string constant
  (`""` is acceptable — the tests check `typeof === 'string'`); anything else
  (including a `$Proxy` wrapping an Error — no unwrapping, `getter-receiver-is-proxy.js`)
  → undefined.
- setter (SetterThatIgnoresPrototypeProperties): `this` not Object →
  TypeError; `this` is the Error glue singleton itself
  (`emitLazyNativeProtoGet` identity compare, `ref.eq`) → TypeError
  (`setter-proxy-wrapping-prototype.js` asserts a PROXY of it is NOT the
  home object and goes on to the traps); own descriptor absent
  (`__getOwnPropertyDescriptor(this, "stack")` — proxy-aware, runs the
  `getOwnPropertyDescriptor` trap) → `CreateDataPropertyOrThrow` =
  `__defineProperty_value(this, "stack", v, w|e|c)` through the Proxy
  `defineProperty` front guard; trap returns false → TypeError
  (`setter-proxy-trap-rejects.js`); present → `__extern_set_strict(this, "stack", v)`
  (the `set` trap; false → TypeError). Abrupt trap completions propagate
  (`setter-proxy-trap-throws.js`).

**D-3 gOPD synthesis.** `builtin-static-gopd.ts`'s proto-receiver arm
(`resolveBuiltinProtoGopdReceiver`, `builtin-value-read.ts`) → for
`(Error, "stack")` emit `__create_accessor_descriptor(get, set, FLAG_CONFIGURABLE)`
with the two identity-stable singletons (`pushBuiltinFnSingletonValueInstrs`,
the species shape at `:440-458`). `isConstructor(get)` false / `new get()`
TypeError = C-3.

### Step M + F — Function reflective values and metadata (M 3 + F 4) — `builtins-cl-M-function-call-value.txt`, `builtins-cl-F-function-reflective.txt`

**M-1 `call` / `apply` / `bind` bodies on the Function glue.** In
`makeGlue.emitMemberBody` add `name === "Function"` arms: `call` — variadic
ABI (`memberIsVariadic` → `(self, thisValue, ref null $vec_externref)`):
`__apply_closure(this, args[0] ?? undefined, args[1..])` (`object-runtime.ts:7288
reserveApplyClosure`, ABI `(fn, recv, argsVec) -> externref`; build the tail
vec with `ensureObjVecBuilders`); `apply` — `CreateListFromArrayLike(arg1)`:
nullish → empty vec, non-object → TypeError (`tryEmitApplyArgArrayTypeError`'s
message), else `__extern_length` + `__extern_get_idx` loop; `bind` — build the
`$__bound_fn{target: this, thisArg, boundArgs}` carrier
(`ctx.boundFnTypeIdx`, the struct `compileFunctionBind`, `calls.ts:8027`,
emits — extract its `struct.new` into a shared helper). `p2` is the probe.
Why this also fixes C-2 / `this-val-not-callable.js`: `<glueClosure>.call(...)`
resolves `.call` as a MEMBER of a function value → the Function glue's `call`
closure → its body now applies the receiver closure.

**M-2 OrdinaryHasInstance reads.** `native-dynamic-instanceof.ts::ensureNativeDynamicInstanceOf`
(`:249`): replace the direct `$Object` field-4 / `$NativeProto` brand reads in
the chain walk (`:455`, `:651`) with a call to `__getPrototypeOf`
(`object-runtime-prototype.ts:346`, proxy-aware — runs the `getPrototypeOf`
trap, `value-get-prototype-of-err.js`), and make `Get(C, "prototype")`
(`:322-363`) go through the accessor-aware `__extern_get` for closure
receivers so a throwing `prototype` getter installed with
`Object.defineProperty(f, 'prototype', {get(){throw}})` propagates
(`this-val-poisoned-prototype.js`; the #3468 closure property bag is where
that define lands — verify `__extern_get` on a closure consults the bag's
accessor entries).

**F-1 `Function.prototype.name`.** `makeGlue` (`array-object-proto.ts:2090-2115`):
extend `dataProps` entries to `[key, value, flags?]` and seed
`["name", "", PROTO_SYMBOL_TAG_DEFINE_FLAGS /* w:false,e:false,c:true */]`
(and `["length", 0]` — needs a numeric value path: `__box_number(0)` instead
of the string constant at `native-proto.ts:687-700`) for the `Function` brand;
`builtin-value-read.ts:825`'s static data-prop read handles string values —
add the number case. **F-4 the 33 s compile**: profile
`Function/prototype/name.js` (`node --cpu-prof` on `.tmp/probe-one.mts`) —
the test is 8 lines of `verifyProperty(Function.prototype, "name", …)`; the
cost is in the harness-driven dynamic descriptor paths over the Function
glue. Fix the hot spot (suspects: repeated `ensureFunctionNativeProtoGlue`
seeding per call site, or the `resolveBuiltinReceiverName` AST scan at
`builtin-static-gopd.ts:186-260` walking the whole file per query — memoise
per (ctx, name)). The row counts only when it compiles under 15 s.

**F-2 `@@hasInstance` descriptor.** Rename the sentinel
`FUNCTION_PROTO_HAS_INSTANCE_MEMBER` (`function-proto-has-instance.ts:23`) from
`"@@hasInstance"` to `"@@2"` (hasInstance id, `builtin-value-read.ts:171`) so
the generic `@@<id>` plumbing applies: `seededNativeProtoSymbolMembersByBrand`
(own-ness), `nativeProtoMemberDisplayName` (`native-proto.ts:800` → name
`"[Symbol.hasInstance]"`), the `<B>.prototype[Symbol.X]` element read
(`builtin-value-read.ts:895-935`). Descriptor bits `{w:false,e:false,c:false}`:
add a per-member flags hook to the glue (`memberDefineFlags?: (member) => number`)
consulted by the seeder (`native-proto.ts:672-676`, today `@@3` is the only
special case) and by the static gOPD synthesis. Update the two
`FUNCTION_PROTO_HAS_INSTANCE_MEMBER` consumers (`FUNCTION_PROTO_METHODS`,
`array-object-proto.ts:376`; the ladder arm at `:2180`).

**F-3 `isConstructor(Function)`.** The harness passes the bare `Function`
identifier as `newTarget` to `Reflect.construct(function(){}, [], Function)`:
`isStaticallyConstructible` (`call-namespace-static.ts:315-340`) lists the
builtin names — add `Function` (and `AsyncFunction` for K) so the static arm
answers; the runtime `fillReflectIsConstructor` brand arm already admits a
reified ctor carrier once `Function` reads as one (`emitBuiltinConstructorIdentity`
name set has it). If the row then hits the #3371 refusal (newTarget ≠
target with no static `.prototype`), it moves to X1 — report it.

### Step J — reflective `Number.prototype.toPrecision` / `Date.prototype.toJSON` (3) — `builtins-cl-J-number-date-reflective.txt`

**J-1.** New `src/codegen/number-proto-format.ts::emitNumberProtoFormatBody(ctx, fctx, member)`
for `toPrecision` (and `toFixed`/`toExponential` for free): thisNumberValue
prologue = `emitBoxedProtoValueOfBody`'s carrier/wrapper arms
(`boxed-proto-valueof.ts:199`), arg → runtime ToNumber (the coercion engine's
externref→f64 walker used by `coerceType(…, f64, "number")`; a closure → NaN),
then the exact range check the direct arm emits (`call-receiver-method.ts:2833-2900`,
RangeError instance) → `number_toPrecision(f64, f64)`
(`number-format-native.ts:896`; ensure the helper is registered —
`ensureNumberFormatNatives` at `:490`). Wire into the `makeGlue` ladder for
`name === "Number"`.

**J-2.** `expressions/builtins.ts:1698 emitDateProtoMemberBody`: add `toJSON`
(§21.4.4.37): `this` nullish → TypeError (ToObject); `tv = ToPrimitive(this, "number")`
via `runtimeToPrimitiveInstrs` (`coercion-engine.ts`); `tv` is a Number and
not finite → `null`; else `Invoke(O, "toISOString")` = `__extern_get(O, "toISOString")`
(for a `$Date` receiver the glue member; for a boxed number
`Number.prototype.toISOString` installed by the test — the native-proto
companion lookup that `__extern_get` on a boxed primitive already performs for
user-added members, verify with `to-object.js`'s `Number.prototype.toISOString = …`),
IsCallable else TypeError, `__call_fn_method_0`. `to-primitive-symbol.js` also
needs H-2.

### Step I — String residue (7) — `builtins-cl-I-string-residual.txt`

**I-1 `String.raw` identity (3).** `call-builtin-static.ts:805-825`: when the
template argument is an IDENTIFIER (not a literal), do not
`materializeStructAsDynamicObject` if its initializer literal took the open
path (`objectLiteralForcesHostPath` — the three tests' templates carry a
`get length()` / defineProperty'd `raw`, i.e. accessors → already `$Object`);
pass the ref through `extern.convert_any`. The helper (`string-raw.ts`) then
runs the `length`/index getters and propagates their abrupt completions.
`nextkey-is-symbol-throws.js`: `__str_raw`'s segment `__extern_toString`
(`string-raw.ts:26`) must throw for a `$Symbol` carrier — the #5152 D.2
throwing variant if it landed, else add a `ref.test ctx.symbolTypeIdx` →
TypeError before the generic ToString.

**I-2 `substr` reflective (1).** `emitStringProtoMemberBody` (`array-object-proto.ts:1005`):
add `if (member === "substr") return emitStringSubstringMemberBody(ctx, fctx, "substr")`
and teach `string-proto-substring.ts` the third mode: second arg is a COUNT
with the `0x7fffffff` absent sentinel and `__str_substr` (the direct arm at
`string-ops.ts:3001-3022` is the reference), sharing the
`emitStringProtoToStringFlat` receiver preamble (so the receiver's throwing
`toString` propagates — `this-to-str-err.js`).

**I-3 normalize (3, land LAST).** `scripts/gen-normalize-tables.mjs` (pattern:
`scripts/gen-case-tables.mjs`, Node's ICU as the offline oracle) emitting
`src/codegen/normalize-tables.ts`: canonical + compatibility decomposition
(flat `[cp, len, c0..c3]`), canonical combining class ranges, primary
composites `[a, b, ab]`, composition exclusions; new
`src/codegen/normalize-native.ts::ensureStrNormalize(ctx)` →
`__str_normalize(str, form:i32) -> str`: full decomposition (recursive,
Hangul algorithmic), canonical ordering (stable sort by CCC within runs),
composition for NFC/NFKC (Hangul + pairwise with exclusions); UTF-16 code
units in/out (`ensureStrToCharVecHelper` for code points). Replace the identity
at `string-ops.ts:3690-3700` with the helper call; the reflective arm of
#5152 B.2 (if present) calls the same helper.

### Step L — `hasOwnProperty(new Error(m), "message")` (1) — `builtins-cl-L-error-instance-message.txt`

`object-runtime-own-props.ts` (`__hasOwnProperty` / `__object_hasOwn`): add a
NARROW `$Error_struct` arm — `message` is own iff the struct's message field
is non-null (`new Error()` has no own message; `new Error("m")` does),
`cause` iff the cause slot is set; everything else falls to the `$props`
bag (`error-props.ts` `ERROR_PROP_BAG_LOOKUP`). Read `carrier-bag-hasown.ts`'s
header first: the arm is confined to the Error carrier so it cannot repeat
#4017's blast radius. gOPD/delete/write for `message` are answered by
`error-props.ts` already (`verifyProperty` then passes).

### Step K — `%AsyncFunction%` (2, stretch) — `builtins-cl-K-asyncfunction-intrinsic.txt`

Reify `AsyncFunction` like a builtin ctor: a brand in `builtin-brands.ts`, a
`$NativeProto` glue `makeGlue(ctx, brand, "AsyncFunction", [], "AsyncFunction")`
(`symbolTag` = `"AsyncFunction"`, `{w:false,e:false,c:true}`), an
`emitBuiltinConstructorIdentity("AsyncFunction")` carrier with `prototype` =
that glue; `.constructor` on an async closure value (`__extern_get` closure
arm — the `.constructor` synthesis `error-ctor-carrier.ts` describes for
error instances is the pattern) → the carrier; `isConstructor` via F-3;
`new AsyncFunction()` → the dynamic Function-ctor route (#4656 runtime-eval
carrier) with an async body. Attempt only after A–L are green.

### What NOT to do

- **No new host imports, ever.** Every body here is Wasm-native; the E step
  REMOVES two (`__new_SuppressedError`, `__new_AggregateError` under
  `noJsHost`). Verify with `imports-of.mts`, not with the runner's
  classification (finding 1 above).
- Never edit `tests/test262-runner.ts` (the `createRealm` stub included), skip
  lists, or `scripts/*baseline*.json`.
- No `--no-verify`; gates chained before every commit (below), also with
  `LOC_GATE_BASE=$(git rev-parse origin/main)`.
- New type queries via `ctx.oracle` only; `oracle-ratchet-allow:` only for a
  genuine `ValType`-level question.
- Don't widen `__hasOwnProperty` generally (Step L is a `$Error_struct`-only
  arm; #4017 cost 684 passes).
- Don't widen H-1 to every well-known symbol — `toPrimitive` (id 3) only.
- Don't touch owned areas (X table): no `Reflect.construct` NewTarget work, no
  String `@@match/@@search/@@split/@@replace` dispatch (#5198 Slice D), no
  realms, no `Proxy.revocable`, no derived-ctor return semantics.
- Don't "fix" `String(sym)` to throw (only implicit ToString throws).
- Don't treat `Function/prototype/name.js` as passing until it compiles under
  the 15 s budget on a quiet box (F-4).

## Acceptance criteria

- Per-step lists green via
  `npx tsx scripts/run-test262-paths.mts .tmp/es2015/builtins-cl-<X>.txt --standalone`.
  Expected flips: G 13, H 11, A 14 (A1 10 + A2 4), B 9 (+2 B-e stretch), B2 1,
  C 8, E 1, D 7, M 3, F 4 (incl. the F-4 compile fix), J 3, I 7 (I-3 is the
  uncertain 3), L 1, K 2 (stretch) — **86 max, ≥ 70 is the bar** (B-e, I-3,
  K and F-4 are the uncertain part; report each unflipped row with its
  residual error in the PR body).
- Step E-0's import listing is `[]` for
  `.tmp/es2015/probes5269/p10-nativeerrors-harness-shape.js`.
- Controls: every row of `.tmp/es2015/builtins-controls.txt` (20 currently-passing
  siblings from the same directories — Symbol `@@toPrimitive` prop-desc/name,
  `Symbol.for`/`keyFor` registry rows, `Function.prototype.apply`/`bind`
  metadata, NativeError `instance-proto`/`is-a-constructor`, Error
  `no-error-data`/`toString/name`, JSON `revived-proxy-revoked`/
  `space-wrong-type`, `String.raw`/`indexOf`/`toPrecision` metadata,
  `Date.prototype.toJSON/called-as-function`, `isNaN/toprimitive-get-abrupt`,
  annexB escape/unescape; verified passing on HEAD 2026-09-01 via
  `run-test262-paths.mts … --standalone`, results in
  `.tmp/es2015/builtins-probes-run1.txt`) still passes, on both lanes
  (`--standalone` and the default js-host lane: the literal lowering (H), the
  JSON dispatch gates (G) and the `.call/.apply` arm (M) are shared code).
- Gates, chained: `node scripts/check-loc-budget.mjs && node scripts/check-func-budget.mjs && node scripts/check-coercion-sites.mjs && npm run -s check:oracle-ratchet && npm run -s check:dead-exports`
  (also with `LOC_GATE_BASE` set to the upstream-main tip).
- `pnpm run test:equivalence:gate` green (H changes an object-literal lowering
  decision and M changes the `.call/.apply` arm — both are exercised by the
  equivalence corpus).

## References

- #5156 / #5152 — wave-1 plans and their Results / "Not attempted" / "New
  findings" sections (the source of clusters A, B, C, D, F, H, I, J, L);
  landed via PR #5244.
- #3176 — standalone JSON codec (`json-codec-native.ts`; the 2026-08-27 slice
  added the internalize-walk Proxy arms Step G mirrors on the stringify side);
  #2166 PR-A/B/C/D — the codec's dispatch gates Step G narrows.
- #4207 / #4265 — transferred-method brand/coercion and the `Function.prototype`
  bucket diagnosis (`.call` transfer, `ToString` of callables) that Steps M
  and C extend; #4492 — NativeFunction constant; #4776 — `Symbol.prototype.valueOf`
  body (Step B's template); #4196 / #3140 — bound-function carrier (M-1 `bind`).
- #2984 / #3006 / #4120 — reified builtin ctor carriers and their own props
  (`builtin-ctor-own-props.ts`, `builtin-static-gopd.ts`), Step A's home;
  #2163 — native Symbol registry; #1467 — symbol description.
- #2861 / #4248 / #2885 — native-proto glue, own-props ladder, descriptor
  synthesis (Steps D, F); #3981 — native [[Construct]] driver (Step E-1);
  #1104 / #1473 — in-module `__new_<Error>` (Step E); #3234 — dispose driver's
  native SuppressedError (E-2's template).
- #5102 — `@@toPrimitive` probe (Step H's consumer); #4616 — the literal
  host-path gate and its lockstep rule.
- #5267 — sibling r2 plan (the runner host-import re-classification finding,
  same method).
- #3371, #5198, #4274 / #4634, #5139, #5140 — owners of the X rows.
- Handover: `plan/agent-context/es2015-standalone-session-handover.md`
  (method notes).

## 2026-09-02 implementation (Opus)

Steps G, H, A, B, C, L and J-1 landed. Measured with
`npx tsx scripts/run-test262-paths.mts .tmp/es2015/builtins-head.txt --standalone`
over the same 150-row list the plan uses.

| | pass | fail | compile_error |
|---|---|---|---|
| before (this branch's fork point) | **0** | 132 | 18 |
| after (post `git merge origin/main`) | **29** | 112 | 9 |

The before run is this branch's own base, not the plan's `c68dea0d2` figure
(0/128/22) — the Promise (#5454), for-of (#5458) and buffers (#5224) waves
landed in between, which moved four rows from `compile_error` to `fail`.

**The after run is the STRICTER of the two.** It was taken after merging
`origin/main`, which carries #5272 — the runner now applies
`standaloneHostImportError` on the original-harness path, so a row that only
"passes" by satisfying an `env::` import from the host no longer counts. Every
flip below survives that check.

All 29 flips are in-scope rows; none of the 64 X rows moved.

### Per step

| step | list | before → after | flipped |
|---|---|---|---|
| G — JSON residue | `builtins-cl-G-json.txt` | 0 → 8 of 13 | `value-symbol`, `parse/revived-proxy`, `value-{object,array}-proxy`, `value-{object,array}-proxy-revoked`, `replacer-array-proxy-revoked`, `replacer-array-wrong-type` |
| H — `[Symbol.toPrimitive]` literals | `builtins-cl-H-…txt` | 0 → 7 of 11 | the 4 annexB `escape`/`unescape` rows, `isNaN`/`isFinite/toprimitive-valid-result`, `indexOf/searchstring-tostring-wrapped-values` |
| A — Symbol namespace | `builtins-cl-A1…`, `A2…` | 0 → 7 of 14 | the 6 `Symbol/*/prop-desc.js` rows, `species/basic` |
| B — Symbol.prototype / wrapper | `builtins-cl-B1…`, `B2…` | 0 → 5 of 11 | `prototype/intrinsic`, `prototype/Symbol.toStringTag`, `toString-default-attributes-strict`, `auto-boxing-strict`, `auto-boxing-non-strict` |
| C — Proxy in the ToString cascade | `builtins-cl-C-…txt` | 0 → 0 of 8 | — (see below) |
| L — Error instance `message` | `builtins-cl-L-…txt` | 0 → 1 of 1 | `Error/message_property` |
| J-1 — reflective `toPrecision` | `builtins-cl-J-…txt` | 0 → 1 of 3 | `toPrecision/precision-cannot-be-coerced-to-a-number-in-range` |

Controls: **20/20 on the standalone lane** after every step. On the js-host lane
4 of the 20 fail (`Error/prototype/toString/name`, `JSON/stringify/space-wrong-type`,
`Date/prototype/toJSON/called-as-function`, `isNaN/toprimitive-get-abrupt`) —
**identical on base**, established by a file-copy A/B of the three files the G
step touches, not assumed.

Focused suite `tests/issue-5269-es2015-builtins-r2.test.ts`: 31 cases, host and
standalone, each standalone case asserting the module imports nothing from
`env`. Five ratchet gates green (also with `LOC_GATE_BASE=origin/main`),
typecheck green, `biome lint src tests scripts` green.

### Findings that change what the remaining work costs

1. **C is blocked behind cluster M, not behind ToString.** The ToString side is
   fixed and measured: `"" + new Proxy(function(){}, {})` and `String(…)` both
   answer `function () { [native code] }`, where both were the string
   `"undefined"`. All six `proxy-*.js` rows nevertheless still fail on their
   SECOND assertion, `assertNativeFunction(new Proxy(f, { apply() {} }).apply)`:
   a dynamic `.apply` read on a proxy answers **NULL** (measured directly —
   `fn.toString` on the result dereferences a null). That is a
   `Function.prototype` member-read gap. `not-a-constructor.js` and
   `proxy-non-callable-throws.js` need the `.call` transfer to reach
   `emitFunctionProtoToStringBody`, which already has the correct
   callable/non-callable split.

2. **The `env::__new_SuppressedError` leak is now VISIBLE, and it is the whole
   of cluster E.** In the after run the two E rows
   (`NativeErrors/message_property_native_error`,
   `Error/prototype/stack/getter-subclass`) are `compile_error` with
   `standalone target emitted host imports: env::__new_SuppressedError (#2961)`,
   where before they were runtime `fail`s with unrelated messages. That is
   #5272's leak check landing on the original-harness path — the plan's finding 1
   predicted exactly this re-classification — not a regression from this
   change-set, which touches nothing in the SuppressedError construction path.
   E-2 (a native `SuppressedError` under `noJsHost`) is now the first thing to
   do for that cluster, and its result is directly readable from the runner.

3. **E-1 as the plan specifies it is unreachable, and was reverted.** The arm
   was written into `native-construct.ts::fillNativeConstructDrivers` and
   instrumented: `fillNativeConstructDrivers` is **never called** for
   `var C = TypeError; new C("m")` — no `__native_construct_N` driver is even
   reserved, because `tryCompileNativeConstruct`'s gate
   (`new-super.ts`, `resolvesToConstructableFunctionValue` &co.) declines for a
   builtin-carrier callee. Whatever lowers that shape is the site to find first;
   until then an arm in the driver is dead code, so none was shipped.

4. **G's five stragglers share one cause outside this issue.** A trapless Proxy
   over a CLOSED typed-vec target does not forward its reads: `p["length"]` and
   `p["0"]` both answer `undefined` through `__extern_get` (measured). That is
   what leaves `replacer-array-proxy` and `value-array-abrupt` failing.
   Separately, `parse/text-non-string-primitive` still answers `0` for
   `JSON.parse(false)`, and `replacer-wrong-type` keeps its value binding a
   closed struct in that module's shape.

5. **H's four stragglers are not the literal.** With the `@@toPrimitive`
   assertion now passing, the `String.prototype.indexOf` rows fail on the NEXT
   one: OrdinaryToPrimitive completeness for the `position`/`searchString`
   arguments (valueOf-before-toString, and the TypeError when neither is
   callable).

6. **`Symbol/species/builtin-getter-name.js` is now one step away.** The A-5
   seed means the accessor IS found; the row fails because the getter's RUNTIME
   `.name` reads `"get"` rather than `"get [Symbol.species]"`, even though
   `ensureStandaloneSpeciesGetterClosure` records the right
   `nativeClosureMeta`. The runtime `.name` read is not consulting that map.

7. **A PROPERTY-form `[Symbol.iterator]: function () {…}` literal is not
   iterable on either lane** — on this change and on its base alike (file-copy
   A/B on `literals.ts`). Only the METHOD form is. Unrelated to this issue, but
   it is why the H precondition fixture asserts a member read.

### Not attempted (as of the first pass)

M+F (7), J-2 (`Date.prototype.toJSON`, 2 — its rows need `toJSON.call(10)` and
`toJSON.call(Symbol())` to find a user-installed `toISOString` on the boxed
primitive's native-proto companion, a different substrate question from the glue
ladder), I (7, of which the 3 normalize rows are a table-generation job), K (2).

## 2026-09-02 second pass (Opus) — J-1 follow-up, E-2, D

Three more commits on the same branch. The pass opened by running the two checks
the first pass still owed (the focused suite and the equivalence gate); the
focused suite failed on its own new fixture, and chasing that produced the first
of these commits.

### J-1 follow-up — an absent precision is `ToString(x)`

Two PRE-EXISTING defects in `src/codegen/number-format-native.ts`, found only
because the reflective and direct spellings of `x.toPrecision()` now disagreed:

1. `emitToPrecision`'s no-arg branch delegated to `toExponential(value, NaN)`,
   an approximation its own comment acknowledged ("close enough for no-arg
   output"). §21.1.3.5 step 2 says an absent precision is `! ToString(x)`, so
   `(7).toPrecision(undefined)` rendered `"7.000000e+0"`.
2. Fixing (1) by calling `number_toString` was silently a no-op: in a module
   whose only number formatting is `toPrecision`, that helper DOES NOT EXIST.
   `emitNativeNumberFormat` pulls `number_toString` in on `needFixed`, but
   `emitToString` itself bails out when `number_toString_radix` is absent — and
   `needRadix` did not ride on `needFixed`. The same broken link also silently
   disarmed toFixed's own `>= 1e21` ToString fallback, whose comment asserts
   "number_toString is guaranteed emitted alongside toFixed".

Measured over the four Number formatting families (138 rows —
toString/toFixed/toExponential/toPrecision), standalone, file-copy A/B:

| | pass | fail |
|---|---|---|
| base | 129 | 9 |
| after | **130** | 8 |

One row flipped (`toPrecision/undefined-precision-arg.js`); nothing regressed.
The host lane over the toPrecision family is byte-identical before and after
(15/2, the same two rows) — it uses the host import.

Also in that commit, both found while diagnosing it:

- the focused suite's standalone lane now compiles with `hostBridge: "always"`,
  exactly as `test262-runner.ts` does (#4035). Standalone defaults to
  `hostBridge: "off"`, which drops the `__exn_render_*` exports (#2962) —
  without them every standalone failure in this file reported the opaque
  `"[object WebAssembly.Exception]"` instead of its assertion text. It adds
  EXPORTS, not imports, so the zero-`env` assertion still means what it says.
- `runLane` renders thrown values through `scripts/lib/wasm-exn-render.mjs`, the
  one renderer the sharded and local runners already share (#3613).

### E-2 — SuppressedError without a JS host

`new SuppressedError(...)` and `SuppressedError(...)` both lowered
unconditionally to `env::__new_SuppressedError`. Both sites now ask
`ensureNativeSuppressedErrorCtor` first (the `$Error_struct` shape the dispose
driver already builds for its LIFO nesting) and keep the import path when it
declines.

E cluster, standalone: **`compile_error` x2 → `fail` x2.** The leak is gone and
both rows reach their assertions for the first time. They now fail for reasons
outside E-2, both confirmed from the runner's own messages:

- `message_property_native_error.js` — "Expected obj[message] to equal
  my-message, actually undefined" — needs **E-1**, whose arm is unreachable as
  the plan specifies it (finding 3 above still stands).
- `getter-subclass.js` — "Function.prototype.call is not yet implemented in
  --target standalone" — needs **M-1**.

Direct probe of the constructor (standalone, zero `env` imports):
`name=SuppressedError`, `message=both`, `error`/`suppressed` identity both hold,
`options.cause` installs, and the call-without-`new` form constructs identically.

### D — the own `Error.prototype.stack` accessor pair

`stack` is the one Error.prototype property that is neither a method nor a data
property, so neither `memberCsv` nor `dataProps` could express it. D-1 adds an
`accessorProps` glue kind that seeds a real getter/setter PAIR; D-2 supplies the
two bodies in a new `src/codegen/error-stack-accessor.ts`.

D cluster, standalone: **0 → 1 pass** (`setter-proxy-trap-rejects.js`). The
descriptor is fully spec-shaped, probed directly:

| | value |
|---|---|
| `typeof d.get` / `typeof d.set` | `function` / `function` |
| `d.configurable` / `d.enumerable` | `true` / `false` |
| `d.get.name` / `d.set.name` | `get stack` / `set stack` |
| `d.get.length` / `d.set.length` | `0` / `1` |
| `hasOwnProperty(Error.prototype,"stack")` | `true` |

**D-3 was not needed and was not written.** The plan called for a
`(Error, "stack")` arm in `builtin-static-gopd.ts`. Measurement says the static
arm already declines — it requires the member to be in `memberCsv`, and `stack`
deliberately is not — so the query falls through to the dynamic path and reads
the seeded companion entry correctly. Adding the arm would have created a second
source of truth for a descriptor that already answers.

The other five D rows fail on `Function.prototype.call` (M-1): every one of them
reaches the accessor as `Object.getOwnPropertyDescriptor(...).get.call(x)`.

### Findings from the second pass

8. **A dependency closure, not a formatter bug, is why `toPrecision()` was
   wrong.** Worth stating separately because the same shape can recur: helper A
   is pulled in on demand X, helper A silently *bails out* when helper B is
   absent, and B's demand condition does not include X. Nothing errors; the
   caller just gets a fallback. Both the toPrecision no-arg branch and the
   toFixed `>= 1e21` branch were disarmed this way, and a comment in the second
   one asserted the invariant that was already false.

9. **`Object.getOwnPropertyDescriptor` on a builtin prototype already reaches
   the seeded companion.** The static gOPD arm's `memberCsv` membership test is
   what routes a non-CSV member to the dynamic path, so a glue that seeds an own
   property outside the CSV (`dataProps`, and now `accessorProps`) does not also
   need a static descriptor arm.

10. **Two pre-existing defects surfaced while validating D, both established by
    file-copy A/B with the change disabled — neither is introduced by it:**
    - `new Proxy(new Error("i"), {})` property access traps with "illegal cast";
    - a statically-typed Error's `e.stack` reads the raw `$Error_struct` field
      instead of invoking the prototype accessor — the static property-access
      fast path shadows it. `typeof e.stack` is `"object"`, not `"string"`.

11. **`$Error_struct` with a null `$message` and a NON-null `$props` reads its
    `message` back as the STRING `"null"`.** `new Error()` (whose `$props` IS
    null) correctly answers `undefined`, and an arbitrary absent key on the same
    value also answers `undefined` correctly — so the defect is the `message`
    arm in `fillExternGetErrorProps`, not the sidecar. E-2 makes this reachable
    (a SuppressedError always has a `$props` sidecar) but does not cause it. The
    focused fixture deliberately does not assert either answer: the spec one
    fails, and pinning `"null"` would enshrine the bug.

12. **`String(<boolean>) !== "true"` can be wrongly true in some standalone
    module shapes.** Two E-2 fixtures failed reporting `got true` while
    expecting `"true"` — i.e. the actual, stringified, WAS `"true"`. The same
    construct passes in a neighbouring fixture in the same file, so it is
    shape-dependent. Not chased; the fixtures now assert identity with a direct
    `if (a !== b) throw` instead, which is what they were really testing.

### Still not attempted

M+F (7), J-2 (2), I (7), K (2), E-1 (needs the real dynamic-`new` dispatch site
first), and the five D rows and eight C rows that are all waiting on the same
thing: **M-1, `Function.prototype.call`/`apply`.** That is now the highest-value
remaining item in this wave — thirteen in-scope rows across three clusters block
on it.

### Final state of the branch

`git merge origin/main` (54 commits, one conflict — see the merge commit), then
re-measured on the merged tree.

`.tmp/es2015/builtins-head.txt`, 150 rows, `--standalone`:

| | pass | fail | compile_error |
|---|---|---|---|
| fork point | **0** | 132 | 18 |
| first pass | 29 | 112 | 9 |
| **final (post-merge)** | **30** | 113 | **7** |

The extra pass is `Error/prototype/stack/setter-proxy-trap-rejects.js` (D). The
two remaining `compile_error`s that left are the E cluster's — the
`env::__new_SuppressedError` leak, now closed, so both rows reach their
assertions. **No row that was passing at the checkpoint regressed**, verified by
diffing the two runs' pass sets rather than by comparing totals.

One more flip lands OUTSIDE this list:
`built-ins/Number/prototype/toPrecision/undefined-precision-arg.js` (the J-1
follow-up), measured over the 138-row Number-formatting families instead.

Required checks on the merged tree:

- **`pnpm run test:equivalence:gate` — PASS.** 24 failing / 1718 passing, all 24
  already in `scripts/equivalence-baseline.json`: "No new equivalence
  regressions", exit 0.
- five ratchet gates green, including with `LOC_GATE_BASE=origin/main` (CI's
  merge-preview base);
- typecheck, biome lint and prettier clean;
- focused suite 38/38.

A note for whoever runs the gate locally next: it is ~70 min unsharded on this
4-core box (CI runs it as 8 shards), and it must be launched DETACHED —
`setsid nohup` — not as a harness background task. Three attempts today were
reaped mid-run by the task supervisor, and the reap writes a pnpm `ELIFECYCLE`
line into the log. That line is the KILL, not a gate failure, and the third
attempt ran to completion with its verdict lost because the reaped wrapper owned
the redirect.

## 2026-09-02 adversarial-review fixes (Opus)

An adversarial review (~230 probe cases, both trees x both lanes, node as oracle)
put the branch on HOLD with three confirmed blockers. All three are fixed, each
with a regression pin that was A/B'd against the defect it guards — a pin that
does not fail on the regression is not a pin.

| # | severity | what | fixed in |
|---|---|---|---|
| F1 | HIGH, standalone regression | a replacer knocked a primitive off the JSON primitive fold; `JSON.stringify(1, fn)` answered `"null"` | `1b482da376` |
| F2 | HIGH, **host**-lane regression | a `[Symbol.toPrimitive]` literal was forced onto the host-object path; `${o}` answered `"[object Object]"` | `a6d3d56e76` |
| F3 | MEDIUM, silent wrong output | a nested var-bound object dropped a key instead of refusing; `{"a":1}` for `{a:1,b:{c:2}}` | `1b482da376` |

### F1 — the `replacerObservable` gate bought nothing and cost six answers

Measured with the gate ON and OFF against the G cluster: **8 of 13 either way.**
It was defensive reasoning with a real cost and no benefit, so it is gone rather
than narrowed. Every value below is back to base and node.

Still pre-existing and NOT claimed as fixed: for a primitive the replacer's
RETURN is ignored (`JSON.stringify(1, (k,v) => "w:"+v)` answers `1`, node
answers `"w:1"`). The pin asserts the regression cannot return — the replacer
never sees a nulled value — rather than pinning a wish.

### F2 — the H-1 predicates were never meant to run on the host lane

Both are `ctx.standalone`-gated now. The host-lane repro output is
BYTE-IDENTICAL to the reviewer's base tree, including its trailing
"Cannot convert object to primitive value" throw.

**The H-2 fixture's host half only ever passed because of the bug.** With the
predicates gated, the host lane answers `called=0` — exactly as base does; node
answers 1. Buying that call count back is what cost `${o}` its @@toPrimitive
result. H-2 is standalone-only now, with a host-lane pin for the half that does
hold there (the coerced VALUE still agrees).

### F3 — a refusal beats a wrong answer

`materializeStructAsDynamicObject` is a SHALLOW open-up, so a nested literal was
copied across as a closed struct no codec arm recognises and the key was
silently dropped. A nested shape now returns `undefined` from the route, before
any operand is pushed, restoring the #1599 refusal that base produced. A FLAT
shape still materializes and still answers correctly, so G-3's real gain is kept.

One row moved as a direct result:
`built-ins/JSON/stringify/replacer-wrong-type.js` **fail -> compile_error**. That
is the intended trade — non-pass either way, and a refusal is honest where the
answer was wrong.

### Re-validation (post-merge, on the fixed tree)

| | pass | fail | compile_error |
|---|---|---|---|
| `builtins-head.txt` (150) | **30** | 112 | 8 |
| `builtins-controls.txt` (20) | **20** | 0 | 0 |

The head pass SET is byte-identical to the pre-review run — the three fixes cost
zero rows and gained zero rows (diffed as sets, not totals). Zero host-import
leak compile_errors. Equivalence gate PASS (24 failing / 1718 passing, all 24 in
the baseline, exit 0). Focused suite 54/54. Typecheck, biome lint, prettier and
all five ratchet gates green.

### F4 — a user-shadowed `Symbol` — DOCUMENTED, not fixed

The A-1 seed gives the `Symbol` carrier 15 well-known own data properties with
no user-shadow check, widening a leak base already had (`for`/`keyFor`).

**Not fixed because the fix is not contained where the review assumed.** The
`sourceShadowsGlobalName` helper the TypedArray lane added takes a
`ts.SourceFile`; `pushBuiltinCtorOwnPropSeed` has no AST node and no SourceFile
parameter, its two callers in `builtin-static-globals.ts` have none in scope, and
`CodegenContext` exposes no entry source file (`callableSourceFiles` is optional
and scoped to cross-module wrapper pre-registration). Threading one through
touches shared globals-seeding code for a LOW finding.

**And I could not reproduce an end-to-end difference.** Two probes on a
`function Symbol(x){…}` program, base vs branch, standalone:

- `Object.getOwnPropertyNames(Symbol)` — **both trees throw** `illegal cast`;
- `typeof Symbol.iterator` / `typeof Symbol.for` / `Symbol(7)` — **both trees
  throw** an identical WebAssembly.Exception.

So the finding stands as a code-level widening of a pre-existing leak, with no
measured behavioural delta in the shapes reachable today. Whoever fixes it needs
the SourceFile plumbing first.

### F7 — native SuppressedError's object model — DOCUMENTED, not fixed

Measured on the branch (standalone), against the spec answer (this host's node
has no `SuppressedError`, so there is no runtime oracle):

| query | branch | spec |
|---|---|---|
| `getPrototypeOf(e) === SuppressedError.prototype` | **false** | true |
| `getPrototypeOf(SuppressedError.prototype) === Error.prototype` | **false** | true |
| `e instanceof Error` | true | true |
| `e instanceof SuppressedError` | true | true |
| `e.constructor === SuppressedError` | true | true |
| `String(e)` | `SuppressedError: m` | same |
| `typeof SuppressedError` | `function` | same |

Five of seven already hold. The two that do not are both prototype identity, and
they are NOT one fix:

- the `.prototype`-parent half *looks* like adding `"SuppressedError"` to
  `ES5_NATIVE_ERROR_CTORS` (`object-get-prototype-of.ts:57`) — but that set feeds
  a second arm (`getPrototypeOf(<Ctor>)`, line 220) whose behaviour for this name
  I did not measure;
- the INSTANCE half needs a real brand + native-proto glue registration for
  SuppressedError, the same substrate D-1 added for the stack accessor.

Shipping only the first would leave a chain that is half-right and harder to
reason about than one that is wholly absent, so neither was made.

### F5 — module-size cost — MEASURED HERE, and the reviewer's figures are stale

The review's numbers were taken against the older merge-base; main has advanced
since. Re-measured by file-copy A/B on THIS tree (revert my hunk, compile, restore):

| program | my change | delta |
|---|---|---|
| `(1234.5678).toFixed(2)` only | `needRadix` riding on `needFixed` | **+41 B** (reviewer: +3,286 B) |
| `[] instanceof Array` only | A-5 species seed widened past Promise | **+3,728 B** (reviewer: +3,498 B) |

The toFixed cost is now noise — main's advance made `number_toString_radix`
reachable by other means. **The species one is real and worth recovering**: a
program that never mentions `Symbol.species` pays 3.7 KB because the `Array`
carrier seeds a species accessor unconditionally. The recovery is a demand gate
mirroring the one the proto seeder already has (`ctx.protoMemberDirty`): set a
`speciesDirty` flag in the pre-scan when a module actually reads a species key,
and skip the seed otherwise. Not attempted here (LOW, and it is a new feature,
not a one-liner).

### F6 — narrowing the J-1 / B claims to the spellings actually measured

| spelling | branch | base |
|---|---|---|
| `var tp = Number.prototype.toPrecision; tp.call(123.456, 4)` | `"123.5"` | (J-1's target) |
| `Number.prototype.toPrecision.call(123.456, 4)` | `undefined` | **`undefined`** |

The one-expression `X.prototype.m.call(...)` spelling is broken **identically on
both trees** — pre-existing, untouched by J-1. So the J-1 and B claims hold for
the VARIABLE-BOUND reflective spelling, which is exactly what the focused
fixtures pin; they were never evidence about the direct spelling.

### Reported but NOT reproduced: host-lane invalid wasm

The review reports that host-lane `JSON.stringify(true, fn, 2)` / `(2, null, 4)`
/ `(false, undefined, 4)` / `(3, {})` emit INVALID wasm on base and branch alike,
and suggests it deserves its own issue. **I could not reproduce it.** Five shapes
tried, each on BOTH trees, all `WebAssembly.validate === true`:

1. `var s = JSON.stringify(...)` with `deferTopLevelInit`;
2. the same without `deferTopLevelInit` (the reviewer's own host options);
3. `console.log('r=' + JSON.stringify(...))`;
4. the same without `deferTopLevelInit`;
5. the probe wrapped in a `P(name, function(){ return ... })` callback, matching
   the `p-json-prim-repl.js` harness shape.

Filing it as confirmed would be inventing evidence, and dismissing it would be
ignoring a reviewer who measured something. It needs the review's exact probe +
epilogue to pin down; the shapes above are ruled out.

## 2026-09-02 round-2 review fixes (Opus)

The round-2 review confirmed F1 and F2 as fully fixed (host rows byte/sha-identical
to base; reintroducing the deleted F1 gate in a copy of the tree reproduces the
exact regression, so those pins are genuinely red against their own defect), and
raised two new blockers plus five smaller items.

| # | severity | outcome |
|---|---|---|
| R2-1 | HIGH | **fixed** — the F3 flatness test resolves VALUES, not just kinds |
| R2-4 | MEDIUM | **fixed** — and it fixes a PRE-EXISTING class, not just the regression |
| R2-5 | medium | **fixed** — the F2 gate now matches its own justification |
| R2-6 | low | **fixed** — the accurate #1599 diagnostic is back |
| R2-7 | low | **fixed** — pin gaps closed; the F2 control's comment/code mismatch corrected |
| R2-2 | — | **refuted by the skeptic**, no action; recorded below so it is not re-derived |
| R2-3 | low | **documented** — pre-existing, deserves its own issue |

### R2-1 — flatness must follow the VALUE

The first F3 cut asked only about the property initializer's syntactic KIND, so it
saw through the BINDING but not the property VALUE. Six spellings still dropped the
nested key: via an identifier, a shorthand (which was not even reached — the old
test returned `true` for every non-`PropertyAssignment`), parentheses, a `const`
binding, a call result, a conditional. All answered `{"a":1}` where node answers
`{"a":1,"b":{"c":2}}` and base COMPILE_ERRORed.

The test now resolves each value the way the binding is resolved, and — the
load-bearing half — treats anything it cannot resolve (call result, conditional,
parameter, import) as NOT flat. Refusing conservatively is right because base
refused all of these: a false "not flat" costs a refusal that already existed,
while a false "flat" silently loses data. The FLAT path is untouched and still
answers `{"a":1,"b":2}`.

### R2-4 — the root cause was pre-existing, and the fix is wider than the report

`[w].join()` returning the empty string was real, but it is NOT the H-1 predicates'
doing. An array literal whose element is an OPEN object picks a CLOSED `$__anon_N`
vec carrier the object does not fit, and the element is silently lost. Measured on
standalone, IDENTICALLY on this branch and on base:

| | before | node |
|---|---|---|
| `var g={get a(){return 1}}; String([g][0])` | `"undefined"` | `"[object Object]"` |
| `[g,g].join("-")` | `"-"` | `"[object Object]-[object Object]"` |

So every literal already forced open — an accessor, a disposal method, a runtime
computed key, a colon-form `__proto__` — was losing its element before #5269
existed. H-1 made `[Symbol.toPrimitive]` literals JOIN that class; that is the
whole of the regression.

The fix is the array-element **lockstep caller** of `objectLiteralForcesHostPath`,
the sibling of the three that already exist for a binding. It resolves an
identifier element through `variableInitializerOf` first, because the element is
usually the BINDING (`var w = {…}; [w]`) — the first cut checked the element
syntactically and changed nothing, the same trap R2-1 names. After it, all six
spellings match node, including the two base got wrong.

### R2-5 — the F2 gate now matches its justification

The gate read `ctx.standalone`, but the reason it exists is "under the NATIVE
PROVIDER a closed struct hides its @@toPrimitive member from the runtime walker".
`--target wasi` and an explicit `semanticProviders: "native-first"` are native-first
without being standalone, so the #5102 fix was inert on exactly those targets — an
under-fix, not a regression. Now gated on
`ctx.standalone || ctx.wasi || semanticProviders === "native-first"`, the same idiom
already used at `literals.ts` L1384. The JS-host lane is none of the three, so F2
stays fixed (63/63 focused, including all four F2 pins).

### R2-6 — the refusal says JSON again

The F3 refusal returned `undefined` and let the call be re-classified downstream, so
the user saw a generic `__get_builtin` / #1472 "dynamic-shape object operation" error
PLUS a spurious "Host import leak" warning about a binary that is never produced —
three diagnostics, none naming JSON. It now reports the #1599 message at the refusal
site with the same `sticky` flag and `return null` shape as the Phase-1 refusal.
Measured after: one diagnostic per offending line, and **zero** "Host import leak"
warnings (was one per file).

### R2-2 — refuted, recorded so nobody re-derives it

The review held that the F3 refusal is wider than the defect, rejecting nested array
literals and nested empty objects that used to answer correctly. The skeptic showed
that evidence was an A/B of the lane against ITSELF with the refusal disabled — a
state that never existed on main. Base compile-errors those shapes too (#1599 rejects
every non-callable, non-array-literal replacer). Nothing regressed.

### R2-3 — documented, pre-existing, wants its own issue

`"" + o` / `o + 1` on an object with a `[Symbol.toPrimitive]` method pass hint
`null` (typeof "object") instead of `"default"`. The observation reproduces, but the
attribution to the F2 gate was rejected by the skeptic: **the base tree exhibits it
on its own**, so `literals.ts` L1803 did not introduce it. Probe: `f2s.js` n2/n3 and
`f2q.js` m3 under `/home/user/js2/.tmp/rev5269r2/`. This is a standalone
`@@toPrimitive` default-hint gap and deserves a separate issue; it is not fixed here.

### Round-3 fixes (2026-09-03)

The round-3 adversarial review put this lane on hold with three HIGH findings
(R3-1/R3-2/R3-3) and one LOW (R3-4). All four are addressed. **Route taken:
PROPAGATE (Route A) for the value defect, plus an outright revert of R2-5.**

**The one defect behind all three HIGH findings.** Step H-1 makes a
`[Symbol.toPrimitive]` object literal an OPEN `$Object` (externref) so the
#5102 runtime probe can find the handler under `__box_symbol(3)`. That makes
"open" a property of the **value**. The only agreement about it, though, lived
in three syntactic lockstep callers, each guarded by
`ts.isObjectLiteralExpression(initializer)` — so the moment the value reached
anything through an indirection (an alias, a property slot, an array element
spelled any other way, a parameter, a return) the consumer still believed it
was a closed struct, the open object null-cast into it, and the value was
destroyed. Two more per-spelling callers would not have closed it; that pattern
had already failed three rounds running.

**The fix answers at the TYPE.** `src/codegen/to-primitive-open-object.ts` is
now the single owner of the question, in two directions:

- producer — `objectLiteralTakesToPrimitiveOpenPath(expr)`, which
  `objectLiteralForcesHostPath` calls (the H-1/H-2 predicates moved here
  verbatim);
- consumer — `typeTakesToPrimitiveOpenPath(tsType)`, a new arm in
  `resolveWasmType` (standalone-gated, same shape as the pure-index-signature
  and foreign-return-fnctor arms beside it).

TypeScript already carries the fact for us. H-1's member symbol propagates into
every derived type (the alias binding, the enclosing literal's field, the
array's element type, an inferred parameter/return). H-2's mutation form
(`o[Symbol.toPrimitive] = f`) leaves nothing on the type, so it is carried by
the literal type's own **identity** instead: `var v = o` gets the very same
`ts.Type` object, while a structurally identical `{ x: 1 }` elsewhere in the
module gets a different one — so the widening reaches every alias and leaks to
nothing else. There is no per-spelling caller anywhere in this fix.

**R3-1 — R2-5 reverted outright.** The gate is `ctx.standalone` again. R2-5's
justification ("the #5102 fix was inert on exactly those targets") is factually
wrong for `--target wasi`: measured against the merge-base, base wasi already
answered `String(w)`, `var v = w; String(v)`, `String(holder.w)` and `v.x`
correctly by a different route. Widening bought 2 rows there and cost 12. Every
wasi row is now byte-for-byte back to base behaviour.

**R3-4 — refusal text corrected.** The message no longer claims a nested
object/array; it says the route is taken only when every property value is
provably a flat primitive, and names the call-result / conditional cases it
also refuses.

#### Measured, three targets, node as the oracle

Base tree = `git archive d7f23a80bf` at `/home/user/js2/.tmp/base5269r3fix`
(materialised for this round, not reused). Probes and the full 94-row table:
`/home/user/js2/.tmp/r3fix/` (`a.js` alias/object family, `b.js` array
elements, `c.js` module-scope, `d.js` the H-2 and accessor-control families,
`e.js` the 20-row ordinary-shape blast-radius control, `j1.js` JSON refusal;
`final-table.txt`). Every row was run on all three of node, base and the lane,
on the host lane, `{target:"standalone", nativeStrings:true}` and
`{target:"wasi", nativeStrings:true}`.

| target | rows | vs base |
| --- | --- | --- |
| host | 46 (+20 control) | **byte-identical** binaries, base vs fixed lane, every row |
| wasi | 46 | **identical values**, base vs fixed lane, every row (R2-5 revert) |
| standalone | 46 | 22 better (all now match node), 23 identical, 1 differently-wrong (`n5`) |

Representative rows (`var w = { [Symbol.toPrimitive](h) { return "P<"+h+">"; }, x: 41 }`), standalone:

| row | node | BASE d7f23a80bf | LANE 4152ff5256 | FIXED |
| --- | --- | --- | --- | --- |
| `var v=w; String(v)` | `P<string>` | `P<string>` | `null` | `P<string>` |
| `var v=w; v.x` | `41` | `41` | `NaN` | `41` |
| `String(holder.w)` | `P<string>` | `P<string>` | `null` | `P<string>` |
| `holder.w.x` | `41` | `41` | TypeError | `41` |
| module-scope `var holder={w:w}` | runs | runs | TRAP null pointer (7/9 rows die) | runs |
| `[(w)].join()` | `P<string>` | `[object Object]` | `""` | `P<string>` |
| `[holder.w].join()` | `P<string>` | `[object Object]` | TRAP null pointer | `P<string>` |
| `[mk()].join()` | `P<string>` | `[object Object]` | `""` | `P<string>` |
| `[cond?w:w].join()` | `P<string>` | `[object Object]` | `""` | `P<string>` |
| `[...arr0].join()` | `P<string>` | `[object Object]` | `""` | `P<string>` |
| `var v=w; [v][0].x` | `41` | `41` | `NaN` | `41` |
| `[w,holder.w].join("~")` | `P<..>~P<..>` | `[oO]~[oO]` | `P<string>~` | `P<..>~P<..>` |
| H-2 `var v=o; String(v)` | `Q<string>` | `[object Object]` | `null` | `Q<string>` |
| H-2 `var v=o; v.x` | `1` | `1` | `NaN` | `1` |

No `env::` import appears in any of the 66 standalone probe modules (`envN=0`
throughout), so nothing here trades value loss for an import leak.

#### What was given up, plainly

- **6 rows on `--target wasi`** — the only gains R2-5 bought there
  (`String(idf(w))`, `var v; v=w; String(v)`, `[w].join()`, a parameter
  element, and the two H-2 rows). They are back to base's `[object Object]`.
  Reason: on that target base was already correct for the aliased and direct
  spellings, and the open-object consumers there were never measured. Widening
  the gate again is a separate, measured change — not a side effect of this one.
- **Nothing on standalone.** All six of the lane's own standalone gains are
  kept, and 16 more rows now match node that did not before.

#### Known residual, stated rather than shaded

- `var v = w; "" + v` on standalone answers `P<null>` where base answered
  `[object Object]` and node answers `P<default>`. Both are wrong; the fixed
  lane is the only one that actually invokes the user's handler, and the wrong
  part is the **hint string**, not the value. This is R2-3 above — the runtime's
  null-hint convention is overloaded (`__to_primitive`'s callers pass
  `ref.null.extern` for BOTH "number" (ToLength) and "default" (concat)), so it
  cannot be fixed at the `@@toPrimitive` call site without picking one of them
  wrongly. Still wants its own issue; deliberately not fixed here.
- R2-4's array-element caller keeps its one-hop, no-paren-unwrap shape. For the
  `@@toPrimitive` family it is now redundant — the type carrier answers every
  spelling — and for the pre-existing open families (accessors, `__proto__`,
  empty-string keys) it fixes the direct spelling and leaves the others exactly
  as base has them. The R3-3 asymmetry note (its sibling in
  `call-namespace-static.ts` unwraps parens and treats unresolvable as *refuse*)
  is therefore no longer load-bearing for this issue, but it is real and
  unresolved.
- 14 test failures across 7 `Symbol.toPrimitive`-adjacent test files reproduce
  **identically on the merge-base** (`.tmp/r3fix/base-tp.log`), on the lane
  before this fix, and after it — pre-existing, not this lane's and not this
  fix's. The lane un-skips 8 of those files' tests and passes them (53 passing
  vs base's 45 + 8 skipped).
- Not run here: the full equivalence suite and test262. Scoped evidence only —
  `tests/issue-5269-es2015-builtins-r2.test.ts` is 68/68 green (63 existing +
  5 new R3-2/R3-1 pins), and the 20-row ordinary-shape control shows zero blast
  radius on all three targets.

## 2026-09-20 Symbol description residual triage (not implemented)

The completed r2/r3 slices above do not establish that A-6's description
coercion requirement is complete. The pinned standalone oracle-14 rows at
compiler `d5e58586d1` still report `built-ins/Symbol/desc-to-string.js` failing:
the first expected `toStringvalueOf` trace is empty. This is historical
selection evidence, not a reproduction on current main or a newly measured
regression. The ES2015 file-edition join retains 1,333 non-pass rows; no global
pass count changes are claimed by this audit.

At upstream `200f7e2c8bc00dfb9a9c50dcc4b6570413f8a567`, source inspection of
`src/codegen/literals.ts::compileSymbolCall` confirms that the native-provider
description still uses an AnyString-targeted `compileExpression` and
`coerceType`. A second, unexecuted hypothesis is reentrant identity loss:
the function increments the global symbol counter before evaluating the
description, then rereads that global for both description storage and its
result. If description conversion creates another Symbol, the outer call
may reuse the inner call's identity and overwrite its description. Source
inspection alone does not prove which runtime route the original takes.

### Proposed next slice and acceptance

1. Obtain exact-hunk clearance for `compileSymbolCall` from the separate IR
   migration owner; a coordination request was sent, but no claim or source
   edit has been made. Keep IR selection, layout, and producer work reserved.
   A one-shot published-overlap check found IR PR 5748 open at
   `60fb42a20c0c71e1f273527571170e38da9e5d1e` without a literals/Symbol file
   change, and IR PR 5753 open at frozen
   `cddba56b768f30eb5d9af29d2954dd69e2b534b5`. The latter's `literals.ts`
   changes are an import and `objectLiteralForcesHostPath`, not
   `compileSymbolCall` or `ensureSymbolCounter`. Preserve those published
   hunks. This establishes published non-overlap only; it is not clearance
   for unpublished work on the other machine.
2. In a fresh current-main worktree, reproduce the unchanged original with
   `scripts/run-test262-paths.mts --isolate --standalone`, saving the terminal
   result and commit. Retain a passing primitive-description control. Check
   the route and zero host imports before attributing the failure.
3. Pair nested-Symbol description controls with native JavaScript: conversion
   order, object-return fallback to `valueOf`, abrupt completion identity,
   dynamic `undefined` versus the string `"undefined"`, and distinct inner /
   outer identities with independently preserved descriptions. Do not infer
   the reentrancy defect from the original's trace failure.
4. If confirmed, use the existing semantic ToString path while evaluating the
   description exactly once. Preserve the call's identity across callbacks
   (or allocate it after successful conversion); do not use the mutable
   global counter as a saved result. Preserve primitive Symbol rejection and
   the host-provider boundary. Derive the implementation from current helper
   contracts rather than copying the old A-6 line-number sketch. In particular,
   `emitArgAsNativeString` is expression-based, stringifies `undefined`, and
   may decline to legacy coercion; it is not by itself Symbol's optional
   description algorithm. Any undefined check and subsequent conversion must
   share the already-evaluated value, not replay the argument expression.
5. Re-run the exact original, the paired controls, neighboring Symbol
   description/registry tests, and normal gates on the final publication
   tree. Publish this as its own completed-fix PR, not as part of the iterator
   fix. If ownership or reproduction disproves the proposed slice, record
   that outcome here before selecting another target.

This is a residual handoff, not a reopening of every completed r2/r3 slice or
a claim that the historical 100% ES2015 goal has been reached.

### Current-main reproduction

The provisioned detached baseline worktree
`/private/tmp/js2-5269-symbol-baseline-terra-20260920` at
`200f7e2c8bc00dfb9a9c50dcc4b6570413f8a567` ran the original together with
`built-ins/Symbol/desc-to-string-symbol.js` as a passing primitive-Symbol
rejection control, using the isolated standalone project runner. The two-row
manifest SHA-256 is
`559ab2b3939aaa7e36a578ffb9580f0e62c5cf524008bbd1dd8b70689b59019f`.
The durable terminal log is
`/private/tmp/js2-5269-symbol-baseline-terra-20260920-original-plus-primitive-20260920.log`.
Result: **1 fail / 1 pass**. The unchanged object-description original still
reports an empty callback trace instead of `toStringvalueOf`; the primitive
Symbol rejection control passes. No production Symbol edits were made.

### Implementation boundary after upstream sync

The coordinating branch now includes upstream
`62221769a87acdc32759c656702eede64936feb5`; the incoming changes since
`200f7e2c8b` are the merged documentation handoff and a differential-test
baseline refresh, not a Symbol compiler change. The two-row receipt above
remains explicitly a measurement at `200f7e2c8b`, not a rerun at the newer SHA.

The source audit separates static primitive-Symbol rejection from dynamic
description conversion. The existing `emitSymbolOperandCoercionThrow` guard
precedes counter mutation, whereas the object-description path targets
`ref_null $AnyString` without observable ToString. Before implementation,
the isolated test lane will measure dynamic undefined, a dynamically carried
Symbol, callback order/fallback, abrupt identity, and nested Symbol identity
and descriptions. In particular, an expression-level ToString helper cannot
be substituted blindly: it would stringify undefined, and a generic native
conversion may accept a boxed Symbol. The intended boundary evaluates once
into a local, distinguishes undefined from other values, rejects a Symbol
value at runtime, and only then performs ordinary ToString. Preserve the
allocated outer identity in a local rather than rereading a counter after
user callbacks. No production Symbol edit is authorized by the empty IR
coordination response; independent regression probes can proceed meanwhile.

### Independent Symbol control baseline at `62221769a8`

The isolated worktree `/private/tmp/js2-5269-symbol-controls-terra-20260920`
contains `tests/issue-5269-symbol-description.test.ts`, with five separately
compiled sources and ordinary assertions. Its corrected baseline finished
**1 pass / 4 fail / 5**; compilation, instantiation, execution and the
zero-import assertions succeeded for every source. The terminal semantic log
is `/private/tmp/js2-5269-symbol-controls-terra-20260920-baseline-retry-20260920.log`.
A second receipt run printed each exact value and `imports=[]` in
`/private/tmp/js2-5269-symbol-controls-terra-20260920-baseline-import-receipt-20260920.log`.

- Omitted versus dynamic undefined: **7/7**, including ES2015 `toString()`
  and supplementary `.description` assertions. Preserve this existing pass.
- An `any` parameter consumed by `Symbol(value)`: **2/3**. The passing string
  control contributes bit 2; the runtime Symbol TypeError bit is absent.
- Observable `toString` then `valueOf`: **0/3** for callback order and stored
  description.
- Abrupt conversion: **0/3** for thrown-marker equality and callback order.
- Nested Symbol creation: **1/7**. Only the inequality bit passes. Because
  the callback never runs, the inner value remains undefined; this is **not**
  proof that reentrant Symbol identities are preserved. Re-measure after
  observable conversion is implemented before attributing counter reuse.

The first attempted run stopped in test-fixture transformation due to a
template-literal comment typo, before compiler execution; it is not a
compiler failure or part of these five measured results. The test harness
also uses the `WebAssembly.instantiate(Module, imports)` Instance return
contract and asserts imports before instantiation. No expected-failure
wrapper masks setup failures, and these focused controls do not replace the
unchanged Test262 original or establish a global pass-count gain.

### Isolated implementation decision

After the measured baseline, the coordinating agent authorized a local-only
implementation in the separate Symbol worktree, limited to
`compileSymbolCall` and a dedicated helper if needed. This supersedes the
earlier blanket source-edit hold, not the IR ownership boundary. Published
PR 5753's literal hunks do not overlap this function; no reply concerning
unpublished other-machine changes has been observed. An isolated patch does
not modify that machine or the shared checkout. Do not integrate or publish
it without a fresh exact-hunk comparison and resolution of any actual
conflict; preserve all IR selection, layout and producer work. Do not treat
the missing reply as affirmative clearance.

A further baseline probe evaluates a string-returning argument expression
that itself creates a Symbol. Unlike the object-description probe, this
exercises reentrancy without depending on the currently missing ToString
callback, allowing the counter-identity hypothesis to be tested independently.

That sixth probe is now measured at `62221769a8`: the ordinary suite finishes
**1 pass / 5 fail / 6**, with no setup failure. The test source SHA-256 is
`9169c40cea0eb8814af70a0ff2bd83ff46ac625f203d26ade38c91771b269e9e`;
the terminal log is
`/private/tmp/js2-5269-symbol-controls-terra-20260920-reentrancy-baseline-20260920.log`.
Direct argument reentrancy scores **34/127**: only the ordinary string
`toString()` bit (2) and outer `toString()` bit (32) pass. Distinct identity
(4) and inner `toString()` (64) fail, independently of object ToString
callbacks. This supports the counter-reuse defect. All six sources assert
zero imports before instantiation.

Do not attribute every missing bit to counter reuse: the ordinary string's
supplementary `.description` bit (1) also fails while its ES2015 `toString()`
control passes. Keep the later-edition accessor limitation separate, and
retain ES2015 identity/`toString()` acceptance rather than silently expanding
this fix to unrelated reflective accessor behavior.

### Isolated native Symbol(description) implementation and receipts

The authorized isolated implementation is based on
`62221769a87acdc32759c656702eede64936feb5` and is limited to
`src/codegen/literals.ts`, the dedicated
`tests/issue-5269-symbol-description.test.ts`, and this issue plan. It does
not alter IR selection, layouts, factories, runtime providers, or the host
description-registration ABI.

The native path now:

1. evaluates the raw description once and evaluates every ignored trailing
   argument in source order before constructor conversion;
2. tests raw `undefined` before conversion, so omission-equivalent undefined
   remains absent while an object whose conversion returns undefined stores the
   string `"undefined"`;
3. applies `ToPrimitive(input, "string")` once, rejects a native Symbol both
   before and after that step, then sends only the non-Symbol primitive through
   the existing `$__any_to_string` helper;
4. allocates/captures the outer id only after successful conversion, retaining
   the id local for the description store and result; and
5. fails closed when the native object/undefined/Symbol/stringifier providers
   are unavailable. The description-store template and both distinct TypeError
   templates are provisioned before numeric indices are captured, so an
   import-index repair cannot double-shift a shared instruction array.

The original post-implementation control exposed one remaining narrow gap:
`Symbol({ toString() { return Symbol("x"); } })` scored **5/7** in
`/private/tmp/js2-5269-symbol-controls-terra-20260920-postprimitive-control-baseline-20260920.log`.
The callback-once bit (1) and `Object(Symbol(...))` TypeError bit (4) passed;
the direct post-`ToPrimitive` Symbol TypeError bit (2) was absent. This is why
the implementation does not call `__extern_toString` after conversion: that
helper would run the correct `ToPrimitive` but let a resulting Symbol reach
the general native renderer.

At the time of the initial focused receipt, the candidate source SHA-256 was
`9ad3122360e16d7e99d732e542592a23a0c5e6c2fb216ab069c890ad1d425c9f` and
the focused test SHA-256 was
`28083423263f6516e0a9b9906981bc3e0488491026db04011c64c2cdf6c19a33`.
With Node v24.19.0 and Vitest v3.2.4, the final focused receipt is
`/private/tmp/js2-5269-symbol-controls-terra-20260920-final-focused-candidate-20260920.log`:
**14/14 harness assertions pass**. Its denominator is deliberately split:

- 10 ordinary ES2015 controls: dynamic undefined, null/boolean/number
  primitive rendering, dynamic Symbol rejection, post-`ToPrimitive` Symbol
  rejection, ignored-trailing-argument order/abrupt completion, object
  fallback, object-to-undefined, abrupt identity, nested conversion, and
  direct argument reentrancy;
- 1 ordinary supplementary preservation control for omitted/dynamic undefined;
- 3 value-only `it.fails` assertions for the separately measured later-edition
  `.description` accessor residual. Compilation, import inspection,
  instantiation, and execution stay in `beforeAll` and are never inverted.

The trailing-argument control independently proves all `ArgumentListEvaluation`
steps relevant here: an ignored side effect runs before `description.toString`,
a static first-argument Symbol throws only after its trailing side effect, and
an abrupt trailing argument prevents `description.toString` while preserving
the thrown marker. The primitive rendering control covers the new direct
`$__any_to_string` consumer for null, boolean, and number descriptions.

#### Void-returning description follow-up — terminal focused rerun

The recorded 14/14 receipt above remains the result for its named test SHA;
it did not cover a direct call whose TypeScript return type is `void`. The
follow-up control (current test SHA-256
`69b36cfdf89073e2d98d9b7103f627bfcf070ef57ba341f604392e6f94a3a3b3`) calls
`Symbol(description())` where `description(): void` increments a counter. It
asserts the effect runs once, the result renders as `Symbol()`, and the result
has a distinct identity from a subsequently omitted-description Symbol.

The public `compileExpression` contract is relevant: with the requested
`externref` type, a `VOID_RESULT` preserves its emitted side effects and pushes
the canonical default externref, which follows the existing native undefined
predicate. The local `rawType === null` branch remains fail-closed for an
actual compile refusal so it cannot erase an existing diagnostic by silently
substituting undefined. The terminal rerun is
`/private/tmp/js2-5269-symbol-controls-terra-20260920-final-focused-void-candidate-20260920.log`:
**15/15 harness assertions pass** with Node v24.19.0 and Vitest v3.2.4. Its
denominator is 11 ordinary ES2015 controls (the ten recorded above plus the
void-return control), one ordinary supplementary preservation control, and
three baseline-confirmed expected value-assertion failures for the separately
tracked later-edition accessor residual. Thus “15/15” is a harness result, not
15 independent conformance passes; compilation, import inspection,
instantiation, and execution remain outside every expected-failure wrapper.

#### Final scoped validation after formatting

The final staged `literals.ts` SHA-256 is
`d9ca35b538b04f7627144adf6b6265ee843ab58074252ef983283d10c1cc8e70`.
The durable normal-chain receipt is
`/private/tmp/js2-5269-symbol-controls-terra-20260920-normal-scoped-gates-rerun-20260920.log`,
which terminated with exit 0 after TS7 typecheck, scoped lint and formatting,
the LOC/function/coercion/oracle ratchets, changed-root execution of this
15-assertion suite, the existing 18/18 numeric-local control, and issue-plan
integrity validation. The explicit `__any_to_string` allowance is limited to
this guarded native Symbol consumer and records why existing object,
undefined, Symbol, `ToPrimitive`, and rendering providers are reused rather
than adding a coercion matrix.

The exact dead-export checker also exits 0 on both candidate and pristine
baseline. It retains the same informational non-retirement observation for
two unrelated dynamic imports (`getBinaryenModule` and
`resolvePlatformCapabilityImport`), so the exit is a preservation result, not
a claim that the repository-wide strict closure is clean.

#### Exact original pair, same runner and manifest

The fixed two-row manifest
`/private/tmp/js2-5269-symbol-baseline-terra-20260920.paths` has SHA-256
`559ab2b3939aaa7e36a578ffb9580f0e62c5cf524008bbd1dd8b70689b59019f` and
contains only:

```text
built-ins/Symbol/desc-to-string.js
built-ins/Symbol/desc-to-string-symbol.js
```

Both sides used the same Node v24.19.0 command:

```text
node --import tsx scripts/run-test262-paths.mts <manifest> --isolate --standalone
```

The pristine detached baseline at the same `62221769a8` source commit, with
`literals.ts` SHA-256
`6febfb7607d0ff1293301febd7102ec2784cec3d918f6e983f7ddffaba8924ef`, was
**1 pass / 1 fail**: `desc-to-string.js` failed at the empty callback trace and
`desc-to-string-symbol.js` passed. The earlier durable baseline receipt is
`/private/tmp/js2-5269-symbol-matched-base-terra-20260920-isolated-baseline-pair-20260920.log`.
The final candidate rerun is
`/private/tmp/js2-5269-symbol-controls-terra-20260920-final-matched-isolated-candidate-pair-20260920.log`:
**2 pass / 0 non-pass**. This is the matched-runner evidence for exactly one
original 1F→P gain; the primitive Symbol original remains P→P.

#### ES2015 description/registry neighborhood comparison

The scoped neighborhood manifest is
`/private/tmp/js2-5269-symbol-description-registry-es2015-20260920.paths`,
SHA-256
`445b961b2e9f7baf4389f1feaba033e9fe1843a47a1bf94bfbd8e1a7aaf3215a`.
It has 19 rows, all verified against
`website/public/benchmarks/results/test262-file-editions.json` as ES2015:
the two description originals, eight `Symbol.for` rows, eight `Symbol.keyFor`
rows, and `Symbol/not-callable.js`. It is a description/registry neighborhood,
not a claim to have rerun all 80 ES2015 files below `built-ins/Symbol/`.

The candidate receipt
`/private/tmp/js2-5269-symbol-controls-terra-20260920-description-registry-candidate-20260920.log`
is **14 pass / 5 fail**; the pristine same-manifest baseline receipt
`/private/tmp/js2-5269-symbol-matched-base-terra-20260920-description-registry-baseline-20260920.log`
is **13 pass / 6 fail**. Among rows that could run in both worktrees, the only
delta is again `desc-to-string.js` 1F→P. The following three failures are
identical and outside this description slice: `Symbol/for/to-string-err.js`
(closure null-pointer runtime error), `Symbol/keyFor/arg-non-symbol.js`
(missing TypeError), and `Symbol/not-callable.js` (missing TypeError).

`Symbol/for/cross-realm.js` and `Symbol/keyFor/cross-realm.js` are deliberately
retained in both manifests. The initial receipt marked them
**infrastructure-unmeasured** because each lacked a compiler-keyed QuickJS
provider; that provisional label is corrected by the paired provider recovery
and reruns recorded below. Do not skip them, change only one side's eval
engine, or infer correctness from either a matched provider error or a matched
realm failure.

The approved provider recovery uses the repository's
`scripts/build-quickjs-eval-provider.mjs` with a source-keyed artifact and a
locally compiled/canary-verified adapter. The candidate and pristine baseline
default keys both reconstruct to `2e2d7736713beeda` with no pin or `OPT`
override; the existing prebuilt artifact directory
`/Users/thomas/Code/js2/.test262-cache/quickjs-artifact-2e2d7736713beeda`
has `libquickjs.wasm` SHA-256
`073742801ba76347371be277f6d275488badce1df6bfb480741548ec2a279d45`, matching
its `build-info.json`. It was verified/copied through the official builder into
each worktree's own keyed cache, which then compiled a worktree-specific
adapter and ran linked-pair canaries. The complete paired results are recorded
under **QuickJS recovery and cross-realm update** below.

The historical `.description` observations were separately compared on the
same candidate and pristine source and each still produced value 0:
`/private/tmp/js2-5269-symbol-controls-terra-20260920-accessor-observation-candidate-20260920.log`
and
`/private/tmp/js2-5269-symbol-matched-base-terra-20260920-accessor-observation-baseline-20260920.log`.
That unchanged later-edition gap is intentionally neither counted as an
ES2015 success nor silently erased by this implementation.

The QuickJS recovery and paired cross-realm reruns below supersede that pending
measurement. Remaining acceptance is the normal TS7/source-gate sequence, a
fresh published-hunk overlap check, and a separately authorized publication
attempt. Egress remains blocked for prior branches; no push or PR is implied by
these local receipts.

#### QuickJS recovery and cross-realm update

The supported QuickJS recovery is now complete on both comparison worktrees.
The candidate builder receipt is
`/private/tmp/js2-5269-symbol-controls-terra-20260920-quickjs-provider-candidate-20260920.log`;
the pristine baseline receipt is
`/private/tmp/js2-5269-symbol-matched-base-terra-20260920-quickjs-provider-baseline-20260920.log`.
Each copied and verified the matching artifact into its own
`.test262-cache`, compiled its own adapter from `src/index.ts`, and ran the
official linked-pair canaries. Both generated adapter key
`d4799bda84cfed0d`, 518166 bytes, against the same artifact SHA-256
`073742801ba76347371be277f6d275488badce1df6bfb480741548ec2a279d45`;
candidate/baseline canary timings were 1974ms/2030ms respectively. Matching
adapter bytes do not imply shared reuse: each official builder invocation used
its own source checkout and own cache destination.

The dedicated two-row ES2015 cross-realm manifest
`/private/tmp/js2-5269-symbol-crossrealm-es2015-20260920.paths` (SHA-256
`2a4648073a41b6739f26bd5f72f72a09a419e9a14d796452eed8fc3bc55c7680`) was
then rerun with explicit `JS2WASM_EVAL_ENGINE=quickjs` and `--isolate
--standalone`. Candidate and pristine baseline are both **0 pass / 2 fail**:

- `built-ins/Symbol/for/cross-realm.js`
- `built-ins/Symbol/keyFor/cross-realm.js`

Both now reach the same real, pre-existing realm exposure error,
`TypeError: Cannot read properties of undefined (reading 'for')`, at the
foreign `OSymbol.for` access. The terminal receipts are
`/private/tmp/js2-5269-symbol-controls-terra-20260920-crossrealm-candidate-20260920.log`
and
`/private/tmp/js2-5269-symbol-matched-base-terra-20260920-crossrealm-baseline-20260920.log`.
This supersedes the earlier **infrastructure-unmeasured** label for those two
rows: provider setup is proven; the identical foreign-realm-global failure is
not part of this `Symbol(description)` implementation.

The authoritative route is `scripts/run-test262-paths.mts` →
`runTest262File` → `assembleOriginalHarness`, which prepends
`scripts/test262-fyi-runtime.js`. That runtime's `createRealm` explicitly
attempts to forward `realmGlobal.Symbol` from `globalThis.Symbol`; the empty
`createRealm` stub in the deprecated synthetic `wrapTest` path is not involved.
The precise lowering cause of the observed undefined foreign constructor is
therefore not assigned here. It is handed to [#4274 — ES2015 true realms:
replace `$262.createRealm` pseudo-realm with IR/runtime realm identity (128
files)](https://js2wasm.loopdive.com/dashboard/issue.html?slug=4274-es2015-true-realms-runtime-ir),
which owns distinct realm intrinsics with the shared global Symbol registry.

#### Local commit/signing checkpoint

The final issue-integrity rerun is terminal exit 0 at
`/private/tmp/js2-5269-symbol-controls-terra-20260920-final-issue-integrity-20260920.log`.
An earlier requested signed commit stopped at `cannot run gpg: No such file or
directory`; this worktree has no configured GPG/SSH signing format, signing
key, signing program, or reachable SSH agent. No credential or global
configuration was invented, and that attempt created no commit, push, or PR.
On 2026-09-20 the user explicitly authorized an unsigned commit and a normal
fork-feature-branch push for completed fixes. This candidate awaits the
serialized normal-hook/commit slot; it will still run ordinary hooks and push
only to `fork`, never to `main`. This is a publication checkpoint, not a claim
that the umbrella issue is complete.

#### Follow-up A2 diagnosis — not part of this patch

The matched neighborhood keeps
`built-ins/Symbol/keyFor/arg-non-symbol.js` red. Source and test review locate
the surviving final assertion at `Object(Symbol("s"))`: earlier primitive,
ordinary-object, array, and arguments-object cases already receive TypeError.
The native `Symbol.keyFor` arm at
`src/codegen/expressions/call-namespace-static.ts:686-712` has a static
non-symbol fast throw, but `Object(Symbol("s"))` is `mixed` and reaches
`compileExpression(..., { kind: "i32" })`. That coercion accepts a broad
externref lane and lets the wrapper become a registry id rather than enforcing
§20.4.2.6's primitive-Symbol brand. It also evaluates only argument zero: both
the static throw path (`:699-705`) and the mixed path (`:709-711`) can skip
ignored trailing arguments even though ArgumentListEvaluation completes before
`Symbol.keyFor` runs.

`ensureSymbolCarrier` already provides the exact native primitive test:
an i32 value branded as `symbol` boxes through `__box_symbol` into the
interned `$Symbol` carrier (`type-coercion.ts:3360-3376`), whose field 0 is the
registry id. A wrapper is a different object carrier and must fail
`ref.test $Symbol`; it must **not** be unboxed through Number or subjected to
`ToPrimitive`. The exported boundary helpers in `symbol-native.ts:224-271` are
host-bridge-gated, so this standalone lowering must emit the existing direct
carrier test/cast locally rather than assume that those exports exist.

**Future isolated A2 ownership and algorithm (not authorized by this
description patch).** Limit production ownership to the native `keyFor` arm in
`src/codegen/expressions/call-namespace-static.ts` plus a new narrow regression
test. Do not modify `symbol-native.ts`, `type-coercion.ts`, any IR selector,
layout/factory, registry ABI, `Symbol.for`, or the JS-host arm.

1. Preflight the existing carrier and registry, provision a local TypeError
   instruction template, flush late-import shifts, then fetch the final
   `$Symbol` type and registry-helper indices. A missing prerequisite must
   decline/fail closed, never revive i32 coercion.
2. Evaluate argument zero exactly once into an externref local; the established
   symbol-branded i32-to-externref conversion supplies the interned `$Symbol`
   carrier. Evaluate each non-spread trailing argument in source order and drop
   it before any brand test. A later abrupt trailing argument therefore wins
   over the eventual TypeError. A spread must use the canonical expanded-call
   route or make this native arm decline; it must never be silently compiled as
   a dropped `SpreadElement`.
3. Test that saved raw value with `any.convert_extern`/`ref.test $Symbol`. On
   failure, throw the §20.4.2.6 TypeError. On success, cast the same saved
   carrier, read only its id field, and call `__symbol_keyfor_native`. This is
   a Type check, not a coercion: `Object(Symbol())`, a plain object whose
   `valueOf` returns a Symbol, and a number all fail without observable
   conversion callbacks.

Required ordinary standalone controls for that future slice are: direct
registered and unregistered primitive ids; the same cases through an `any`
parameter; `Object(Symbol("s"))` rejection; a fake object whose conversion
methods count calls (TypeError with zero conversion calls); and two
ArgumentListEvaluation cases proving a normal ignored trailing effect occurs
before rejection while an abrupt trailing effect propagates instead of the
brand TypeError. Setup/compile/instantiate/import checks must remain outside
any expected-failure wrapper.

The first authoritative manifest is exactly
`built-ins/Symbol/keyFor/arg-non-symbol.js`; a matched pristine/candidate
isolated pair must establish its current verdict before a fix claim. The
immediate positive retention neighbors are
`built-ins/Symbol/keyFor/arg-symbol-registry-hit.js` and
`built-ins/Symbol/keyFor/arg-symbol-registry-miss.js`. The cross-realm row
remains #4274 work, and reflection metadata/not-a-constructor rows are not
evidence for this brand-only slice.

**IR/ownership boundary.** At source base
`62221769a87acdc32759c656702eede64936feb5`, published #5748
`60fb42a20c` has no `call-namespace-static.ts` diff. Published #5753
`cddba56b768` does touch that file, but its Symbol-area hunk changes the
`Symbol.for` return brand; the `keyFor` instructions above are context-only.
It also changes `type-coercion.ts` and IR-owned files, which this slice must
not touch. This is a narrow current-hunk observation, not clearance for
unpublished work: recheck the exact overlap after synchronization before any
implementation or publication.

## Status check 2026-12-25 (#9516)

Back to `ready`: no open PR and no commit since 2026-09-20. The open points above are unchanged.
