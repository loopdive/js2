---
id: 5138
title: "ES2015 standalone: typedarray conformance wave 1"
status: done
completed: 2026-12-25
sprint: current
created: 2026-08-28
updated: 2026-12-25
priority: high
horizon: l
feasibility: medium
task_type: conformance
area: codegen
es_edition: ES2015
goal: standalone-mode
requested_by: claude/fable-es2015
loc-budget-allow:
  - src/codegen/tonumber-fast-paths.ts
  - src/runtime.ts
  - src/codegen/dataview-native.ts
  - src/codegen/ta-dyn-mop.ts
  - src/codegen/iterator-native.ts
  - src/codegen/ta-hof-map-filter.ts
  - src/codegen/ta-ctor-meta.ts
  - src/codegen/expressions/new-super.ts
  - src/codegen/expressions/call-receiver-method.ts
  - src/codegen/registry/types.ts
func-budget-allow:
  - src/codegen/dataview-native.ts::emitTaDynCtorConstructFromLocals
  - src/codegen/ta-dyn-mop.ts::fillTaDynViewMopArms
---

# ES2015 standalone: typedarray conformance wave 1

LOC-growth allowance rationale (2026-08-28, extended 2026-08-29): the clusters
below add new codegen arms (iterable-protocol construct arm, dyn-view
length-sentinel resolution, ValidateTypedArray guards, descriptor arms) to the
files listed in `loc-budget-allow` — measured growth is expected and granted
for this change-set. The 2026-08-29 pass adds
`src/codegen/tonumber-fast-paths.ts` for the §7.1.4 `ToNumber(Symbol)` throw
arm (cluster D) and grows `src/codegen/ta-ctor-meta.ts` for the cluster-E
constructor descriptor arms.

## Problem

540 ES2015-bucket test262 tests under `built-ins/TypedArray/**` and
`built-ins/TypedArrayConstructors/**` fail on the standalone target
(re-verified 2026-08-28 against head on branch
`claude/es2015-test262-standalone-9vij99`: all 540 from the day-old baseline
still fail — 528 FAIL + 12 COMPILE_ERROR, 0 already fixed). The failures are
NOT 540 independent bugs: six root causes cover all of them, and the top one
(dynamic-constructor argument protocols) alone accounts for ~41%. This is one
of the largest single work packages standing between current standalone
conformance and the 100% ES2015 goal.

**Target list**: `.tmp/es2015/wp-typedarray-current-fails.txt` (540 paths,
regenerated 2026-08-28). Per-cluster path lists:
`.tmp/es2015/ta-cl-{A-arg-protocols-and-misc,B-proto-model,C-detach,C-validate,D-coercion-abrupt,E-descriptors,F-CE-reflect-construct,F-CE-reflect-set}.txt`.
Probe: `cd /home/user/js2 && npx tsx .tmp/run-standalone.mts --list <file>`
(split lists >150 lines; some tests take up to 20 s). Minimal repro probes
from the analysis are saved under `.tmp/probes/ta-*.js` (runnable via
`npx tsx .tmp/run-standalone.mts "../../.tmp/probes/<name>.js"`).

**Two measurement traps, established during this analysis:**

1. **The harness's "(Testing with X and makeArray.)" suffix is unreliable.**
   `Function.name` on the test262 harness factory functions is broken in
   standalone — ALL 8 `typedArrayCtorArgFactories` report `.name ===
   "makeArray"` (probe `.tmp/probes/ta-names.js`). A failure attributed to
   "makeArray" is usually actually the `makeIterable` or
   `makeResizableArrayBuffer` iteration. Do not cluster by suffix.
2. **The 48 detach tests need the QuickJS eval artifact locally.** They use
   `$262.detachArrayBuffer`, which routes through the `js2wasm:runtime-eval`
   seam; without `.test262-cache/quickjs-artifact-*/libquickjs.wasm` the probe
   reports a bogus `JS2WASM_EVAL_ENGINE=quickjs but the quickjs provider is
   not built` error. Build it via `scripts/quickjs-artifact/build.sh` (see
   `scripts/quickjs-eval-provider.mjs`, #4238) or read the true failures from
   the CI standalone baseline
   (`.test262-cache/test262-standalone-current.jsonl`) — e.g.
   `some/detached-buffer.js` really fails with "Expected a TypeError to be
   thrown but no exception was thrown at all".

## Current failure clusters

Ordered by count descending — partial completion maximizes yield.

| # | Cluster | Count | Root cause (file:function) | Sample tests |
|---|---------|-------|----------------------------|--------------|
| A | Dynamic-ctor argument protocols | 224 | `src/codegen/dataview-native.ts:emitTaDynCtorConstructFromLocals` (L4418): (A1) no iterable-protocol arm — `new TA(objWithSymbolIterator)` falls to the ToIndex count arm → 0-length view; (A2) auto-length sentinel `-1` leaks from `.length` reads on `$__ta_dyn_view` over resizable buffers (`registry/types.ts:getOrRegisterTaDynViewType` L556 — subtypes `$__vec_base`, so generic length reads return raw field0); (A3) plain-vec copy arm admits only `f64`/`i32`/`externref` carriers (L4663) — string-element array literals (`new TA(["0","0","0"])`) fall to count arm → 0 | `TypedArray/prototype/forEach/callbackfn-arguments-without-thisarg.js`, `TypedArray/prototype/reduceRight/callbackfn-returns-abrupt.js`, `TypedArray/prototype/fill/fill-values.js` |
| B | Missing %TypedArray% intrinsic + shared prototype model + species | 145 | No two-level prototype chain: `TA.prototype.hasOwnProperty("forEach")` is `true` (should be false — methods must live on %TypedArray%.prototype); `Object.getPrototypeOf(Int8Array)` is null → harness `var TypedArray = ...` line makes every later `TypedArray.*` read throw "Cannot access property on null or undefined". `src/codegen/ta-dyn-mop.ts` (MOP arms), `src/codegen/ta-ctor-meta.ts:fillTaCtorGetMetaArm`, `src/codegen/builtin-prototype-brand.ts` | `TypedArrayConstructors/prototype/forEach/inherited.js` (+32 more `inherited.js`), `TypedArrayConstructors/Uint8Array/prototype.js`, `TypedArray/Symbol.species/result.js`, `TypedArray/prototype/map/speciesctor-get-ctor.js` |
| C | ValidateTypedArray entry guards (detach + brand + callable) | 73 | Method entry never runs §23.2.4.3 ValidateTypedArray: (C1, 48 tests) detached view (backing byte-vec length forced to −1, `ta-dyn-mop.ts` L26/L1916) reads as effective length 0 → silent no-op instead of TypeError (`slice` already guards via `emitArrayBufferDetachedCheck`, `dataview-native.ts:171` — the pattern to copy); (C2, 25) non-TA receiver (`TA.prototype.indexOf.call({}, 0)`) and non-callable callbackfn (`sample.forEach(42)`) silently no-op — probe `.tmp/probes/ta-symbol.js`. Dispatch: `src/codegen/expressions/call-receiver-method.ts`, HOF loop entries in `ta-dyn-mop.ts`/`ta-hof-map-filter.ts` | `TypedArray/prototype/some/detached-buffer.js`, `TypedArray/prototype/sort/invoked-as-method.js`, `TypedArray/prototype/every/callbackfn-not-callable-throws.js` |
| D | Symbol/abrupt coercion of method arguments | 49 | `ToNumber(Symbol)` does not throw TypeError, and abrupt completions from `valueOf`/`toString` of index/offset args are swallowed, in the externref→f64 coercion path (`src/codegen/type-coercion.ts` / `__to_primitive`/`__unbox_number` natives). Probe: `sample.fill(Symbol())` returns normally | `TypedArray/prototype/fill/fill-values-symbol-throws.js`, `TypedArray/prototype/set/array-arg-return-abrupt-from-tointeger-offset.js`, `TypedArrayConstructors/ctors/object-arg/throws-setting-obj-valueof.js` |
| E | Ctor/proto data properties + descriptors | 37 | `Float64Array.prototype.BYTES_PER_ELEMENT` → NaN, `Uint16Array.BYTES_PER_ELEMENT` static read throws; `name`/`length` descriptors report `configurable: false` (ES2015 wants true); `from`/`of` not own props. `src/codegen/ta-ctor-meta.ts:fillTaCtorGetMetaArm` (L36) + the #2896 `fillBuiltinFnMeta` descriptor arms; #4490 owns own-property coherence | `TypedArrayConstructors/Float64Array/prototype/BYTES_PER_ELEMENT.js`, `TypedArrayConstructors/Float64Array/name.js`, `TypedArray/from/prop-desc.js` |
| F | Compile errors: Reflect residuals | 12 | (F1, 6) `Reflect.set` with explicit receiver refused in standalone (#2046, in-progress); (F2, 6) `Reflect.construct` NewTarget whose `.prototype` GETTER throws — the `custom-proto-access-throws.js` family still refused post-#3371. `src/codegen/expressions/new-super.ts` §#3371 arm | `TypedArrayConstructors/internals/Set/key-is-valid-index-reflect-set.js`, `TypedArrayConstructors/ctors/length-arg/custom-proto-access-throws.js` |

Cluster evidence (all re-measured 2026-08-28 on head with the probes named
above): `new TA(makeIterable(TA,3))` → length 0; `new TA(<resizable ab>)` →
`.length === -1`; `new TA(["0","0","0"])` → length 0; while
`new TA([1,2,3])`, `new TA(makeArray(TA,3))` (an `Array.from` result),
`new TA(makeArrayLike(TA,3))` and fixed-buffer `new TA(buf)` all work. The
harness runs every test body through 8 arg factories in order
`[makePassthrough, makeArray, makeArrayLike, makeIterable, makeArrayBuffer,
makeResizable*, makeGrown*, makeShrunk*]`, so nearly every cluster-A test
passes its early iterations and dies at `makeIterable` (A1) or the resizable
factories (A2) — fixing A1 without A2 moves almost nothing to green.

## Implementation Plan

Work the clusters in order (A → F). Each step ends with a re-run of that
cluster's path list through the probe; expected yield is stated per step.
General constraints: **no new host imports without a standalone fallback**
(this issue is standalone-only — every fix must be a Wasm-native arm; the
runner fails any test whose module emits host imports). New codegen needing
type info goes through `ctx.oracle` (`src/checker/oracle.ts`), never the raw
TS checker (oracle-ratchet gate).

### Step 0 — setup (30 min)

Build the QuickJS eval artifact (`scripts/quickjs-artifact/build.sh`) so the
48 detach tests are measurable locally; if the toolchain is unavailable,
validate cluster C1 against the CI baseline jsonl instead and say so in the
PR. Re-run `.tmp/es2015/wp-typedarray-current-fails.txt` through the probe to
confirm the starting point.

### Step 1 — cluster A: dyn-ctor argument protocols (224 tests)

All in `emitTaDynCtorConstructFromLocals`
(`src/codegen/dataview-native.ts:4418`) and the length-read path.

1. **A1 — iterable-protocol arm.** §23.2.5.1: usingIterator is checked
   BEFORE the array-like path. In the `$Object` arm (~L4560), first probe the
   arg for a callable `Symbol.iterator` property; if present (and not
   null/undefined), materialize it with `ensureNativeArrayFromIterN`
   (`src/codegen/iterator-native.ts:632`) — the exact pattern of
   `emitStandaloneIterableMaterialize` (`iterator-native.ts:972`, #3100 S5) —
   then reuse the existing `$ObjVec` copy arm on the materialized result.
   Edge cases: `iterator-is-null-as-array-like.js` (a null `@@iterator` must
   take the array-like path — do not throw); `iterator-not-callable-throws.js`
   (non-callable non-null `@@iterator` → TypeError);
   `iterating-throws.js` (abrupt from `next()` must propagate as-is, not be
   wrapped — today the wrap turns Test262Error into TypeError, the
   "Expected a Test262Error but got a TypeError" signature).
2. **A2 — length-sentinel resolution.** `$__ta_dyn_view` deliberately
   subtypes `$__vec_base` so generic `.length` reads hit field 0 — which
   stores `-1` for auto-length (length-tracking) views over resizable
   buffers. Add a `$__ta_dyn_view` arm AHEAD of the `$__vec_base` arm in
   `__extern_length` (its emitter lives in the object-runtime natives; grep
   `__extern_length` in `src/codegen/`) and in any `.length` fast path in
   `ta-dyn-mop.ts`, computing the live length exactly as
   `pushTaDynViewInBoundsLen` (`dataview-native.ts:3221`) /
   `pushTaDynViewEffectiveLen` (`:3921`) do: stored >= 0 → stored (with the
   shrunk-window OOB→0 rule), else `max(0, buf.length − byteOffset) /
   elemSize`.
3. **A3 — ref-element vec copy arm.** The plain-vec copy loop (~L4663)
   skips every carrier key except `f64`/`i32`/`externref`, so a
   string-element array literal's `ref_<n>` vec falls to the count arm. Admit
   ref-struct-element carriers: `array.get` the element, box to externref
   (`extern.convert_any`), then the same `coerceType externref→f64`
   (ToNumber) the `$ObjVec` arm uses. Strings like `"0"` must convert via
   ToNumber (the harness's `makeArray` fills with `"0"` strings).

Do NOT try to make the count arm smarter (ToIndex of an object is correct
spec behavior once real array-likes/iterables are peeled off first). Do NOT
add a JS-host import for iteration. Expected yield: the majority of the 224
(tests whose only failing iterations are makeIterable/resizable); the
remainder of cluster A are per-method value/coercion details that fall to
steps 3–4.

### Step 2 — cluster B: %TypedArray% intrinsic + prototype model (145 tests)

The architectural step. Required semantics: `Object.getPrototypeOf(Int8Array)`
= %TypedArray% (a function-like value, `length` 0 in ES2015+, own
`Symbol.species` getter returning `this`); `Object.getPrototypeOf(TA.prototype)`
= %TypedArray%.prototype; the ~20 prototype methods are OWN on
%TypedArray%.prototype ONLY (`TA.prototype.hasOwnProperty("forEach")` must be
false); per-kind prototypes own only `constructor` and `BYTES_PER_ELEMENT`;
calling %TypedArray% throws TypeError (`TypedArray/invoked.js`).

Approach — extend the synthetic-meta/MOP layer, do not build a full object
graph: follow #4490's D7 direction (Int8Array's ctor is already a real
mutable `$Object` carrier — see the `k === 0` skip in
`ta-ctor-meta.ts:57`). Mint two intrinsic singletons (a %TypedArray% carrier
and a %TypedArray%.prototype carrier, real `$Object`s so gOPD/defineProperty
compose), then: (i) answer `getPrototypeOf` on `$__ta_ctor` values / per-kind
prototype brands with them (the MOP arms in `ta-dyn-mop.ts` and the
`__object_getPrototypeOf` native); (ii) route `hasOwnProperty` /
`getOwnPropertyDescriptor` on per-kind prototype brands so the method names
report NOT-own but reachable (the lookup falls through to the
%TypedArray%.prototype carrier); (iii) put the `Symbol.species` accessor
(returns `this`) and `BYTES_PER_ELEMENT` statics on the right owners.
Coordinate with `src/codegen/builtin-prototype-brand.ts` (existing per-proto
brand machinery) and `builtin-value-read.ts`. The `speciesctor-get-*` family
additionally needs SpeciesConstructor (§7.3.20) in `map`/`filter`/`slice`/
`subarray` to read `this.constructor` then `@@species` through the new chain
— implement after (i)–(iii); treat the custom-ctor-invocation subset as
stretch for this wave.

While in this area, fix the `Function.name` collision that makes all 8
harness factories report `"makeArray"` (probe `.tmp/probes/ta-names.js`) —
the name lookup for user function declarations read as values collides on
shape (see `function-instance-meta-methods.ts` / `__builtinfn_get_meta`
consumers). It costs little here and un-poisons every future TypedArray
triage.

### Step 3 — cluster C: ValidateTypedArray guards (73 tests)

1. **C1 — detach guards (48).** The detach marker already exists (backing
   byte-vec `length` = −1; `$DETACHBUFFER` sets it — `ta-dyn-mop.ts:1986`).
   `ArrayBuffer.prototype.slice`/`resize` already throw via
   `emitArrayBufferDetachedCheck` (`dataview-native.ts:140-171`) and CI
   proves the pattern (slice/detached-buffer PASSES today). Emit the same
   check → `throw TypeError` at the entry of every %TypedArray%.prototype
   method on the dyn-view path: the generic `__hof_*` loop entries, the
   `map`/`filter` helpers (`ta-hof-map-filter.ts`), and the scalar methods
   (`set`, `copyWithin`, `fill`, `subarray`*, `slice`, `sort`, `indexOf`
   family, iterators, `Symbol.toStringTag` is exempt — returns undefined).
   Watch the tests where detach happens DURING iteration
   (`callbackfn-detachbuffer.js`): the guard must re-check per §23.2.3.x
   (mostly: subsequent reads yield undefined, no throw — read each test).
   *`subarray` does NOT throw on detached (§23.2.3.27) — check per-method
   spec text before adding a guard blindly.
2. **C2 — brand + callable checks (25).** At method dispatch
   (`call-receiver-method.ts` and the ta-dyn arms): non-TA receiver →
   TypeError (covers `invoked-as-method`/`invoked-as-accessor` — these need
   step 2's %TypedArray%.prototype to exist so the method VALUE is reachable
   to `.call` in the first place); non-callable callbackfn/comparefn/predicate
   → TypeError before the loop (probe: `sample.forEach(42)` silently
   no-ops); `from`/`of` invoked as plain functions (this not a constructor) →
   TypeError.

### Step 4 — cluster D: Symbol/abrupt coercion (49 tests)

One mechanism: the standalone externref→f64 ToNumber path (`coerceType` in
`src/codegen/type-coercion.ts` routing to the `__to_primitive` /
`__unbox_number` natives in `src/runtime.ts`) must (a) throw TypeError on a
Symbol operand, (b) propagate abrupt completions from `valueOf`/`toString`
un-swallowed. This same family is being worked area-by-area in
#5102/#5117/#5118/#5120/#5123 — check `git log origin/main` and the claim
ref for a landed shared fix BEFORE implementing; if a shared symbol-brand
throw already exists, this step is wiring it into the TA method argument
sites (`fill`, `copyWithin`, `set` offset, `indexOf`/`lastIndexOf`/`includes`
fromIndex, `slice`/`subarray` begin/end, `join` separator, `sort` comparefn
results, ctor object-arg ToPrimitive). The `join` illegal-cast crashes
(`join/return-abrupt-from-separator.js`) are the same site: a Symbol
separator reaches `__str_flatten` uncast.

### Step 5 — cluster E: descriptors + statics (37 tests)

In `fillTaCtorGetMetaArm` (`ta-ctor-meta.ts:36`) + the #2896
`fillBuiltinFnMeta` descriptor arms: report `name`/`length` as
`configurable: true` (ES2015 changed these from ES5); add
`BYTES_PER_ELEMENT` to both the ctor meta arm (static) and the per-kind
prototype brand (value 1/2/4/8, writable:false enumerable:false
configurable:false); make `from`/`of`/`name`/`length` answer hasOwnProperty
as own props of the ctor. #4490 (in-progress) owns ctor own-property
coherence — coordinate with its owner; if #4490's D7 migration lands first,
these become plain `$Object` property definitions instead of meta arms.

### Step 6 — cluster F: Reflect residuals (12 CEs)

F1 (`Reflect.set` receiver) belongs to #2046 (in-progress) — check the claim
ref; if active, leave it and note the dependency; if stale, implement per
#2046's plan. F2: the #3371 arm refuses when NewTarget's `prototype` cannot
be statically resolved; the 6 remaining tests only need the GETTER-THROWS
path (access `newTarget.prototype`, propagate the abrupt completion) — they
never construct successfully, so no distinct-proto plumbing is needed:
evaluate the `prototype` get through the MOP (which throws the test's
Test262Error) before reaching the refusal.

### What NOT to do (any cluster)

- No new host imports without a standalone fallback (the runner's
  `standaloneHostImportError` fails the test regardless of behavior).
- Never edit `tests/test262-runner.ts`, its skip lists, or
  `scripts/*baseline*.json` (main is the baselines' sole writer).
- Do not "fix" by special-casing harness function names or test paths.
- Do not rebuild helper bodies at finalize — splice arms per the
  `fillBuiltinFnMeta` discipline (`ta-ctor-meta.ts` header).
- Run the ratchet gates before every commit (chained, never piped):
  `node scripts/check-loc-budget.mjs && node scripts/check-func-budget.mjs &&
  node scripts/check-coercion-sites.mjs && npm run -s check:oracle-ratchet &&
  npm run -s check:dead-exports`.

## Acceptance criteria

- All tests in `.tmp/es2015/wp-typedarray-current-fails.txt` (540 paths,
  2026-08-28) pass via
  `npx tsx .tmp/run-standalone.mts --list <chunk>` (split into ≤150-line
  chunks). Partial completion is acceptable per-cluster in count-descending
  order; state the per-cluster residual in the PR.
- Every test in `.tmp/es2015/wp-typedarray-passing-spotcheck.txt` still
  passes (measured 2026-08-28: 37/40 pass locally; the 3 "failures" —
  `slice/detached-buffer.js`, `Symbol.toStringTag/detached-buffer.js`,
  `ctors/buffer-arg/length-to-number-detachbuffer.js` — are the local
  quickjs-artifact gap, not regressions; they pass in CI. With the artifact
  built locally, all 40 must pass.)
- All source-ratchet gates pass (loc-budget with this issue's
  `loc-budget-allow` grant, func-budget, coercion-sites, oracle-ratchet,
  dead-exports).
- Equivalence tests pass (`npm test -- tests/equivalence.test.ts`).

## Results

### Wave 1 recon (2026-08-28) — superseded numbers, kept for the findings

The first pass landed an A1 iterable-construct arm and an A2 length-sentinel
arm and measured **2** of the 540 green. Its two durable findings — the
`makeIterable` delegation shape is broken UPSTREAM of the TypedArray
constructor, and the harness's own failure formatting is unreliable in
standalone — are restated under "Findings for wave 2" below. That pass's code
is not in this change-set; the numbers below are a fresh base-and-after
measurement taken on 2026-08-29 from this worktree's own runs.

### Wave 1 (2026-08-29)

**Counts** — `npx tsx .tmp/run-standalone.mts --list <chunk>`, standalone
target, both rows measured in THIS worktree (base run first, on unmodified
HEAD `8270bbba`; after run on the committed tree):

| List | Before | After |
|---|---|---|
| `.tmp/es2015/wp-typedarray-current-fails.txt` (540) | 0 pass · 528 FAIL · 12 CE | **33 pass** · 494 FAIL · 13 CE |
| `.tmp/es2015/wp-typedarray-passing-spotcheck.txt` (40) | 37 pass | **37 pass** (no regression) |

The 3 spotcheck non-passes are the documented local quickjs-artifact gap
(`slice/detached-buffer.js`, `Symbol.toStringTag/detached-buffer.js`,
`ctors/buffer-arg/length-to-number-detachbuffer.js`), unchanged before and
after. The 13th CE is `fill/detached-buffer.js` reporting `compilation timeout
(31 s)` — a load artifact of running three probe chunks concurrently on a
4-core box, not a code change: it is one of the quickjs-gap tests and it fails
either way.

**Landed**

- **Cluster E — TypedArray constructor own-property descriptors** (24 tests),
  `src/codegen/ta-ctor-meta.ts`.
  - `TA.BYTES_PER_ELEMENT` (§23.2.6.2) now answers from the `$__ta_ctor`
    `__builtinfn_get_meta` arm, which buys the value, `hasOwnProperty`, and the
    `writable: false` write refusal in one arm. Its descriptor needs
    `configurable: false`, so a dedicated `__builtinfn_gopd` arm is spliced
    ahead of the generic `get_meta` → `FLAG_CONFIGURABLE` prologue. Before:
    `Float64Array.BYTES_PER_ELEMENT` threw "Cannot access property on null or
    undefined". (8 tests — Int8Array already worked through its `$Object`
    carrier, #4490 D7.)
  - `TA.name` / `TA.length` were VISIBLE but not DELETABLE, and
    `propertyHelper`'s `isConfigurable` is `delete obj[k]; return
    !hasOwnProperty(obj, k)` — so every `verifyProperty(..., {configurable:
    true})` failed with "descriptor should be configurable" despite the
    descriptor already reading correctly. A `$__ta_ctor` arm in
    `__builtinfn_delete` tombstones through the same `__fninst_*` bag the
    closure arms use (identity-keyed on the receiver's eqref — a plain struct
    needs no per-carrier slot), and `get_meta` now consults that bag before
    claiming the key. (16 tests.)
- **Cluster D — §7.1.4 `ToNumber(Symbol)` throws** (9 tests),
  `src/codegen/tonumber-fast-paths.ts`. The standalone `__unbox_number` answers
  NaN for every shape it does not recognise, Symbols included, so
  `sample.fill(Symbol())` filled with NaN instead of throwing TypeError. A
  brand test now sits between `__to_primitive` and `__unbox_number` in the
  fused `__to_number` helper — the spec's own position, so a bare Symbol and a
  `{valueOf(){return sym}}` throw at the same step.
  - The guard is deliberately NOT inside `__unbox_number`: that native is also
    the numeric-key probe for `__extern_set` on a vec receiver
    (`object-runtime.ts` ~L11001, "NaN = non-numeric key"), and `arr[sym] = v`
    is an ordinary property write that must not throw. Verified by probe:
    `o[sym] = 7; o[sym] === 7` still holds.
  - The static-oracle Symbol guards (`unary.ts` and friends) already covered
    `+sym` / `Number(sym)`; this is the DYNAMIC path, which is the one the
    test262 harness exercises (`sample` is `any`).

**Not landed / findings for wave 2**, in the order that would unlock the most:

1. **Cluster A is still pinned on one defect, now localised further.** The
   harness's `makeIterable` builds
   `obj[Symbol.iterator] = function () { return src[Symbol.iterator](); }`, and
   `for…of obj` / `Array.from(obj)` / `new TA(obj)` all yield ZERO elements.
   Measured this pass (probes `.tmp/probes/piter*.js`):
   - `src[Symbol.iterator]()` on an array DOES produce the right value — the
     `@@iterator` element-call arm in `call-tail-dispatch.ts` (#3013) routes a
     standalone array receiver to the native `.values()`, an `$IterRec`. Good.
   - `Array.from(f())` where `f` returns that record **passes**.
   - `Array.from(obj)` with a hand-written `{ next(){…} }` iterator **passes** —
     so `__iterator`'s OBJ arm and the `__array_from_iter_n` `objGuard` drain
     are both working.
   - Only the DELEGATING shape fails. An "adopt the record" arm was added to
     both `buildIteratorBody` tails (`ref.test $__IterRec` on the `@@iterator`
     call result → return it unchanged) and did NOT move the probe, so the
     record the delegating closure returns is not reaching that test. **Next
     step: dump `__iterator`'s WAT for `.tmp/probes/deleg.ts` and find what the
     `__apply_closure` result actually is.** The arm was reverted rather than
     shipped unmeasured; it is a two-block diff worth re-trying once that is
     known. Every cluster-A test needs all 8 factories to pass, so nothing in
     that 224 can go green until this does.
   - A separate, real gap found on the way: `var f = arr[Symbol.iterator]` (the
     property READ, not the call) is an `illegal cast` in standalone — the
     `%Array.prototype.values%` interception in `property-access.ts` is
     `!noJsHost`-gated and standalone has no callable value to hand back.
2. **The remaining ToInteger-index Symbol sites** (`slice` end, `subarray`
   begin, `indexOf`/`lastIndexOf`/`includes` fromIndex — ~6 tests) do not route
   through the fused ToNumber; they call `__unbox_number` directly from the
   native method arms (`ta-hof-map-filter.ts`, `call-receiver-method.ts`).
   Routing those through `__to_number` extends this pass's fix at low cost.
3. **`TA.prototype.BYTES_PER_ELEMENT` and `TA.prototype` identity** (~17 tests)
   need an own DATA property on the per-kind `$NativeProto` companion, which
   today seeds only methods plus the #4491 `constructor`. That is a new
   mechanism in `native-proto.ts` (`pushCompanionConstructorSeed` is the
   precedent), not a descriptor arm.
4. **Clusters B (%TypedArray% intrinsic), C (ValidateTypedArray guards) and F
   (Reflect residuals) were not started.** Note that most of cluster C's and
   the "callbackfn-returns-abrupt" family's failures are DOWNSTREAM of cluster
   A: they read "no exception was thrown at all" because the loop body never
   ran over a zero-length view, not because the guard is missing.
5. **Cluster E is NOT already served**, contrary to the wave-1 recon note. The
   VALUES read correctly; it is the DESCRIPTOR and DELETE surfaces that failed,
   and those are what this pass fixed. Re-measure before trusting a "already
   works" note about a property.

**Measurement note** (carried forward, re-confirmed). The harness's own failure
formatting is unreliable in standalone: `String(value)` throws for several value
shapes and `assert._toString` then falls back to the unimplemented
`Object.prototype.toString`, so an assertion failure can surface as
`TypeError: Object.prototype.toString is not yet implemented` and the rendered
«…» values can be garbage. Write probes with boolean asserts
(`assert.sameValue(x === 3, true, "…")`) and read WHICH assert failed, never the
printed values. Also: `typeof null === "object"`, so a probe that checks
`typeof it === "object"` to prove an iterator exists proves nothing — check
`it === null` explicitly (this cost a diagnosis cycle here).

**Equivalence.** `tests/equivalence/**` (218 files) runs in 30-file batches —
the whole directory OOMs a vitest worker in this container. Three failures are
PRE-EXISTING on unmodified HEAD, verified by reverting both changed files and
re-running the same three files: `arguments-nested-and-loops.test.ts`
("for-loop with function declaration in body"), `array-inline-return.test.ts`
("find does not hijack return"), `delete-sentinel.test.ts` ("delete string
property makes it undefined").

## References

- **#2872** (ready, unclaimed) — the prior `built-ins/TypedArray/prototype/**`
  standalone cluster issue (294 tests, #2870-era measurement). This issue
  supersedes its stale numbers; adopt its file, don't re-derive.
- **#3177** (ready, unclaimed) — `TypedArrayConstructors/**` internals/ctors
  (356 tests, 2026-07-12 measurement); its slice-4 expando work landed (the
  `$__ta_dyn_view.expando` field). Same territory as clusters A/E/F here.
- **#2046** (in-progress) — Reflect.set receiver (cluster F1). Coordinate.
- **#3371** (done) — Reflect.construct NewTarget; cluster F2 is its residual
  getter-throws path.
- **#4490** (in-progress) — builtin ctor own-property coherence / D7
  ctor-as-real-$Object (clusters B/E). Coordinate; Int8Array already migrated.
- **#2896** (done) — builtin function name/length meta natives (clusters B/E
  build on its fill/splice discipline).
- **#3054** (done) — resizable AB + dynamic `new ctor(rab)`; cluster A2 is a
  gap in its auto-length sentinel story.
- **#1645 / #1350** (ready / blocked-dup) — the original detached-buffer
  guards issue (cluster C1).
- **#1567** — TypedArray length-descriptor splice side effects (cluster E
  adjacency).
- **#2593** (done) — element-width wrapping; reuse its conversions in A3.
- **#1907** — standalone builtin static-method value reads (cluster E
  from/of adjacency).
- **#5102 #5117 #5118 #5120 #5123** — the in-flight ES2015 symbol-coercion
  family (cluster D shares the mechanism).
- **#1523 / #4238** — $262 host object / QuickJS eval seam (why detach tests
  need the artifact locally).
- **#5139** — sibling wave-1 issue (class work package), same program.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `37dd4d850c` (2026-08-29); the test262 file it names passes in the standalone baseline of 2026-12-25.
