---
id: 2042
title: "standalone: Object.defineProperty/defineProperties residual — __obj_insert illegal cast + descriptor semantics over $Object (~340 tests)"
status: done
completed: 2026-12-25
sprint: 64
created: 2026-06-10
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen, runtime
language_feature: objects, property-descriptors
goal: standalone-mode
related: [1888, 1472, 1905, 739, 797]
test262_bucket: standalone-defineproperty
test262_count: 340
es_edition: es5
origin: "2026-06-10 standalone-vs-host baseline diff: 365 defineProperty + 177 defineProperties gap rows; ~217 are #1472/#1888-owned refusals, the rest are real standalone runtime bugs tracked here."
---

# #2042 — standalone defineProperty/defineProperties residual

## Problem

`built-ins/Object/defineProperty` (365 gap rows) + `defineProperties` (177)
split into three failure classes in standalone where host passes:

**A. Runtime trap — compiler bug (37+ rows):**
`illegal cast [in __obj_insert() ← __defineProperty_value ← test]`
e.g. `built-ins/Object/defineProperty/15.2.3.6-4-*`. The supported
`__defineProperty_value` fast path itself feeds `__obj_insert` a
wrongly-typed key or value (likely numeric/symbol key reaching the
string-keyed insert arm). This is the same `$Object` runtime as #2039's
`__obj_find` signature and could be fixed in the same slice.

**B. Wrong descriptor semantics — runtime asserts (~300 rows incl.
defineProperties):** tests that compile and run but fail
`verifyProperty(...)` / flag checks:

- `assert(accessed, 'accessed !== true')` — accessor `get`/`set` from the
  descriptor object never invoked,
- `assert.sameValue(beforeWrite, true, 'beforeWrite')` — ValidateAndApply
  ordering ([§10.1.6.3](https://tc39.es/ecma262/#sec-validateandapplypropertydescriptor)),
- `assert(propertyDefineCorrect, …)` — attribute defaults (writable/
  enumerable/configurable default **false** for fresh descriptors,
  [§6.2.6.6 CompletePropertyDescriptor](https://tc39.es/ecma262/#sec-completepropertydescriptor)),
- redefinition rejections that must throw TypeError and don't.

**C. Loud refusals (already owned — NOT this issue):** ~217 rows
`'__defineProperty_desc' … is not yet supported in --target standalone
(#1472 Phase B)` — accessor-descriptor support is #1888 Slice 5 (D5,
`$PropEntry` funcref slots). This issue should land after or alongside that
slice and re-measure.

## Suggested approach

1. Fix A first (small, mechanical): typed-key dispatch before `__obj_insert`
   — numeric and symbol keys must take their own arm or be normalized; add a
   brand check instead of an unconditional `ref.cast`.
2. For B: implement ValidateAndApplyPropertyDescriptor over the `$PropEntry`
   flag word — attribute defaults, [[Configurable]] transition rules, and
   TypeError on invalid redefinition. `verifyProperty` harness coverage makes
   the spec-order observable, so follow §10.1.6.3 step order exactly.
3. Re-run the defineProperty/defineProperties directories standalone and
   reassign any residual rows.

## Acceptance criteria

- 0 `illegal cast` rows under `built-ins/Object/defineProperty` standalone.
- `verifyProperty`-based attribute-default and redefinition tests pass
  (≥150 of the ~300 class-B rows).
- TypeError thrown (catchable) on invalid redefinitions — no traps.
- Host mode unchanged; equivalence test for numeric + symbol keys through
  `Object.defineProperty` in standalone.

## Progress

### PR-A — key cast fix (2026-06-14, dev-b) — DONE

ToPropertyKey the `Object.defineProperty` key at the call site so a numeric /
boxed key reaches the string-keyed `$Object` runtime as a `$AnyString`,
eliminating the `illegal cast` trap (class A, 37+ rows).

- New helper `emitStandaloneDefinePropertyKeyToString` in
  `src/codegen/object-ops.ts` routes the compiled key externref through
  `__extern_toString` (host import in JS mode; native runtime helper in
  standalone), gated on `ctx.standalone` so host output stays byte-identical
  (the host `__defineProperty_value` JS import ToPropertyKeys the key itself and
  would alias a pre-stringified Symbol).
- Applied symmetrically in both the value path
  (`emitExternDefinePropertyValue`) and the accessor path
  (`emitExternDefinePropertyNoValue`).
- Verified: `Object.defineProperty(o, 0, {value:5})` no longer traps in
  standalone (was `illegal cast`); string-key define round-trips unchanged
  (`o.foo`); host mode untouched. Tests in `tests/issue-2042.test.ts`.
- Symbol keys: out of scope for Part A (the string-keyed runtime cannot
  represent them); the `15.2.3.6-4-*` illegal-cast rows are numeric, not symbol.

### Remaining (PR-B — senior follow-up)

- ValidateAndApplyPropertyDescriptor / CompletePropertyDescriptor over the
  `$PropEntry` flag word (class B, ~300 rows): attribute defaults, redefinition
  rules, catchable TypeError. Out of scope for this PR.
- Standalone defineProperty value readback via numeric/computed member access
  (`o[0]`) and enumeration (`Object.keys` / `getOwnPropertyNames`) over
  defineProperty'd keys are separate pre-existing gaps (the latter is refused
  loud under #1472 Phase B) — not introduced by PR-A.

## Implementation Plan (architect, 2026-06-17) — s63 gate slices S1, S3, S4

This issue owns three of the six #1472-gate slices (see the #1472 coordinating
spec for the full map). They are stackable; land S1 → S3 → S4.

### S1 — `__obj_find` / `__obj_hash` key ToPropertyKey hardening (kills `illegal_cast`)

**Root cause.** `src/codegen/object-runtime.ts`:

- `__obj_find` (~L482): unconditional `ref.cast $AnyString` on the key param at
  **L496** (`any.convert_extern` → `ref.cast`).
- `__obj_hash` (the hash helper, ~L289 per #2046): same unconditional cast.

Any caller passing a **non-string externref key** traps with
`illegal cast [in __obj_find()]` (~170 rows: `← __extern_set`, `←
__getOwnPropertyDescriptor`). #2042 PR-A only ToPropertyKey'd the
`Object.defineProperty` **call site**; every other caller (computed numeric
member access `o[0]`, `Reflect.get(o, 1)` — #2046 PR-D, descriptor reflection)
still feeds a boxed number straight into the cast.

**Fix — central runtime coercion, not N call-site patches.**

- Add `__to_property_key(externref) -> externref` native in object-runtime.ts:
  - `ref.test $AnyString` → return unchanged.
  - else if `ref.test`-able as a boxed number → `number_toString(unbox)` →
    canonical decimal `$NativeString` (reuse the `number_toString` + boxing
    helpers `ensureObjectRuntime` already registers early — see #2036 PR-1).
  - else (Symbol / other) → emit the existing #1472 loud refusal, NOT a trap.
- Call it once at the **top of `__obj_find` and `__obj_hash`** (guarded so a key
  already `$AnyString` skips the work), so the downstream `ref.cast $AnyString`
  is always safe. This single change covers every public entry
  (`__extern_get`/`__extern_set`/`__extern_has`/`__getOwnPropertyDescriptor`/
  `__delete_property`) without touching their bodies.

**Wasm IR pattern** (prepended in `__obj_find`, key in param 1):

```wasm
local.get $key
any.convert_extern
ref.test $AnyString
i32.eqz
if
  local.get $key
  call $__to_property_key
  local.set $key
end
;; existing: local.get $key ; any.convert_extern ; ref.cast $AnyString ; …
```

**Edge cases.**

- Key already a `$NativeString` cons (un-flattened) → `ref.test $AnyString` still
  true (AnyString covers cons+flat); the existing `strFlatten` handles it.
- `o[-0]` / `o[1.5]` → `number_toString` already yields `"0"` / `"1.5"` per
  §6.1.6.1.20 Number::toString — matches `{0: x}` storage and host behaviour.
- Symbol key under standalone: loud refusal is correct (string-keyed `$Object`
  cannot represent it); do not silently coerce to `"Symbol(...)"`.

**Acceptance signatures.**

- Zero `illegal cast [in __obj_find()]` rows under standalone.
- `Reflect.get(o, 1)` returns `o["1"]` (closes #2046 PR-D — coordinate so the two
  don't both add a coercion helper; #2046 PR-D should consume **this** helper).
- `o[0] = 5; o[0]` round-trips on an open `any` object.
- Test: extend `tests/issue-2042.test.ts` — numeric computed get/set, and
  `Object.getOwnPropertyDescriptor(o, 0)` no longer traps.

### S3 — Descriptor reflection natives (depends on nothing; unblocks S4 + #2046 S5)

**Root cause.** Still in `STANDALONE_REFUSED_IMPORT`
(`src/codegen/expressions/late-imports.ts` L52-70, via the `__getOwn*` /
`__defineProperty*` prefixes) — never added to `OBJECT_RUNTIME_HELPER_NAMES`:
`__getOwnPropertyNames`, `__getOwnPropertySymbols`,
`__getOwnPropertyDescriptors` (plural), `__defineProperty_desc`. The singular
`__getOwnPropertyDescriptor` + `__defineProperty_value`/`_accessor` already
exist natively, so these are mechanical extensions over `$Object`/`$PropEntry`/
`$ObjVec`.

**Fix — all in `src/codegen/object-runtime.ts`; add each name to
`OBJECT_RUNTIME_HELPER_NAMES`** (routes it through `ensureObjectRuntime` before
the Phase A refuse gate; defined funcs ⇒ no import ⇒ no index shift):

- `__getOwnPropertyNames(externref) -> externref`: clone `__object_keys` but
  **drop the enumerable filter** (include non-enumerable live entries); insertion
  order; non-`$Object` → empty `$ObjVec`.
- `__getOwnPropertySymbols(externref) -> externref`: return an empty `$ObjVec`
  (the string-keyed runtime holds no symbol keys — correct approximation, lets
  symbol-free tests pass instead of refusing).
- `__getOwnPropertyDescriptors(externref) -> externref`: new `$Object`; for each
  own key (`__getOwnPropertyNames`) `__extern_set(out, key,
__getOwnPropertyDescriptor(o, key))`.
- `__defineProperty_desc(externref obj, externref key, externref desc)`: read
  `value`/`get`/`set`/`writable`/`enumerable`/`configurable` off `desc` via
  `__extern_get` (+ `__to_bool`/`__extern_has` for presence), then dispatch to
  the existing `__defineProperty_value` (data desc) or `__defineProperty_accessor`
  (accessor desc). This is the generic `Object.defineProperty(o, k, descObj)`
  path used when the descriptor shape isn't a static literal (404 refusal rows).

**Edge cases.**

- Mixed descriptor (both `value` and `get`) → TypeError per §10.1.6.3 — defer the
  _validation_ to S4; S3 just routes data-vs-accessor by which keys are present.
- `desc` is not an object → §6.2.6 ToPropertyDescriptor TypeError; S4 territory,
  S3 may approximate by treating absent keys as undefined.

**Acceptance signatures.**

- `built-ins/Object/getOwnPropertyNames/*`, `getOwnPropertyDescriptors/*` rows
  move from refusal → pass.
- `Object.defineProperty(o, k, runtimeDescObj)` compiles+runs (was 404
  `__defineProperty_desc` refusals).

### S4 — ValidateAndApplyPropertyDescriptor semantics (depends on S3)

**Root cause.** ~300 `verifyProperty` `assertion_fail` rows
(`assert(propertyDefineCorrect)`, `assert.sameValue(beforeWrite, true)`,
`assert.throws(TypeError, …defineProperty…)`) — the native define writes the
`$PropEntry` without §10.1.6.3 ValidateAndApplyPropertyDescriptor / §6.2.6.6
CompletePropertyDescriptor.

**Fix.** In `__defineProperty_value` / `__defineProperty_accessor` / the S3
`__defineProperty_desc`, before the `$PropEntry` write:

1. `__obj_find` the existing entry.
2. Absent + object non-extensible (`OBJ_FLAG_NON_EXTENSIBLE`) → catchable
   TypeError.
3. Present + non-configurable (`FLAG_CONFIGURABLE` clear) → enforce the §10.1.6.3
   transition table: reject configurable/enumerable change, reject data↔accessor
   flip, reject writable false→true, reject value change when writable:false →
   `emitThrowTypeError` (existing exn-tag pattern).
4. New entry → apply CompletePropertyDescriptor defaults (writable/enumerable/
   configurable default **false**) to the flag word.

Follow §10.1.6.3 step order exactly — `verifyProperty` makes ordering observable
(`beforeWrite`/`afterWrite` probes). Reuse `OBJ_FLAG_*` + `$PropEntry` `FLAG_*`.

**Acceptance signatures.**

- `built-ins/Object/defineProperty/15.2.3.6-4-*` redefinition-throws pass.
- `verifyProperty`-based attribute-default rows pass (≥150 of the ~300 class-B).
- TypeError is catchable (no trap) on invalid redefinition.
- Host/gc mode byte-identical (all changes `ctx.standalone`-gated or inside
  `ensureObjectRuntime`).

## S3 — descriptor-reflection natives, READ SIDE (2026-06-17, dev-2)

Landed the read-side descriptor-reflection natives over `$Object`/`$PropEntry`,
host-free under `--target standalone`/`wasi` (previously refused #1472 Phase B):

- **`__getOwnPropertyNames`** — own string keys INCLUDING non-enumerable, in
  OrdinaryOwnPropertyKeys order (§10.1.11.1: integer indices ascending, then
  string keys by insertion). Backed by a new **`__obj_ordered_all`** sibling of
  `__obj_ordered` (same compaction + selection sort; the `FLAG_ENUMERABLE`
  filter dropped). The two register from a shared `buildOrderedBody(includeNonEnum)`
  factory but each gets a FRESH locals array — `registerNative` stores the locals
  array by reference and a later lowering pass mutates it, so sharing one
  cross-corrupted both (root-caused an `array.len expected arrayref` emit error).
- **`__getOwnPropertySymbols`** — always `[]` (the string-keyed `$Object` runtime
  holds no symbol keys; correct for every symbol-free object, which is all of
  them here). Lets symbol-free tests pass instead of refusing.
- **`__object_getOwnPropertyDescriptors`** (the `__object_`-prefixed name the
  call site requests) — fresh `$Object` mapping each own key (from
  `__getOwnPropertyNames`) to `__getOwnPropertyDescriptor(o, key)`. Reuses the
  singular descriptor builder so accessor/data shape + flags stay consistent.

All in `src/codegen/object-runtime.ts`; names added to
`OBJECT_RUNTIME_HELPER_NAMES` so they resolve native (define ⇒ no import ⇒ no
index shift) ahead of the Phase-A refuse gate. Host/gc output byte-identical
(the JS imports own those paths there).

Tests: `tests/issue-2042-s3.test.ts` (9 cases — names count/non-enumerable
inclusion/int+string keys, symbols [], descriptors per-key + coverage, empty
receiver, Object.keys-unregressed control, host-free compile). All pass;
prettier/biome/tsc clean. Sampled real test262: `getOwnPropertyNames` 10/20,
`getOwnPropertyDescriptors` 5/18 now pass standalone (were ~all refused).

**Deferred — WRITE SIDE (`__defineProperty_desc`):** implemented in principle
(delegate to the working native `__defineProperties` via a one-entry
`{ [key]: desc }` map — verified `Object.defineProperties` works), but its sole
call site (`Object.create(o, descs)` with an identifier descriptor value) trips
the **#2043** late-import index-shift emit bug, so registering it converts a
clean refusal into a messier #2043 binary-emit error with NO test gain. Left as
a loud refusal until #2043 is fixed; the helper + its set entry land then as a
follow-up. Issue stays `in-progress` for S4 (ValidateAndApplyPropertyDescriptor)
and the deferred write side.

Coordination: S1 (task #33, PR #1629) and S3 are BOTH authored by dev-2 and both
edit `object-runtime.ts` (the `OBJECT_RUNTIME_HELPER_NAMES` set +
`ensureObjectRuntime`). S1 edits the `__obj_find`/`__obj_hash` region + adds
`__to_property_key`; S3 adds new helper functions (read-side reflection +
`__obj_ordered_all`) and appends to the helper-names set. The two regions are
disjoint except the append-only set; whichever PR merges second does the small
`object-runtime.ts` merge resolution (same author, so no cross-agent handoff).

## S4 — CALL-SITE layer (2026-06-21, sdev-validate) — `object-ops.ts`

Complement to sdev-reflect's runtime-helper S4 (`object-runtime.ts`). The
**typed-struct / literal-receiver** redefine path is a DIFFERENT code path from
the native `$Object` runtime: `const o: any = {}` lowers to an open typed struct,
so `Object.defineProperty(o, "x", …)` takes the `struct.set` path in
`compileObjectDefineProperty` (object-ops.ts), NOT the native
`__defineProperty_value`. That path had its own §10.1.6.3 redefine-throw bug:

- **Root cause.** The `needsValueCompare` guard (fires when the prior descriptor
  is non-writable/non-configurable) built its "Cannot redefine property" throw as
  `global.get <ctx.stringGlobalMap.get(msg)>`. Under nativeStrings (auto-on for
  `--target standalone`/`wasi`) that map returns the **`-1` sentinel**, so a
  SECOND value-define on the same key (`defineProperty(o,"x",{value:5});
defineProperty(o,"x",{value:6})` in one function) reached binary emit as
  `global index out of range — -1` (the **#2043** late-import-shift class). It
  ALSO threw a **bare string**, so `assert.throws(TypeError, …)` (test262
  `verifyProperty`) never matched — a latent §10.1.6.3 conformance bug in BOTH
  modes (host threw the string too).
- **Fix.** Both compare branches (f64 / i32) now route the throw through
  `emitThrowTypeError` via the body-swap pattern (mirrors
  `buildTemporalThrowInstrs`). Standalone gets an inline `$NativeString` message +
  the in-module `__new_TypeError`; the thrown value is a real catchable TypeError
  instance in both modes. SameValue (5≡5 allowed) and the
  writable-non-configurable value-change-allowed rules are preserved (they sit
  before the throw).
- **Scope note (NOT this slice).** `getOwnPropertyDescriptor` readback returning
  `undefined` for a runtime-stored key on an empty `const o:any={}` literal (the
  dot-vs-bracket dual-storage / value-rep substrate) is the #2187 substrate gap
  (sdev-strdispatch) — deliberately untouched here. CompletePropertyDescriptor
  attribute-default false-encoding was already correct in `computeRuntimeFlags`.

Tests: `tests/issue-2042-s4-callsite.test.ts` (8 cases — two-value-define compile,
non-config redefine throws + `instanceof TypeError`, uncaught throws, SameValue
no-throw, writable value-change no-throw, single-define unregressed). All pass;
tsc clean. The 3 pre-existing `object-mutability` equivalence failures
(`isFrozen`/`isSealed`/`isExtensible` stubs) are identical on pristine main —
unrelated. Distinct files from sdev-reflect's runtime PR (object-ops.ts +
this test only).

## S4 — ValidateAndApplyPropertyDescriptor (2026-06-21, sdev-reflect)

PROBE-VERIFIED on main HEAD 075d90ee5. Two prior blockers had cleared since the
issue was last touched, narrowing S4's real scope:

1. **#2043 (late-import index-shift class) is now DONE**, which unblocked the
   write-side `__defineProperty_desc` the S3 note had deferred — runtime
   descriptor objects, `Object.create(proto, descs)`, widened-struct define and
   dynamic-object define all now work on main. So the "write-side descriptor
   native" is effectively landed; it is NOT redone here.
2. **CompletePropertyDescriptor defaults (§6.2.6.4) were already correct** — a
   fresh data desc with omitted attributes already inserts with
   writable/enumerable/configurable = false (the host flag encoding's
   unspecified-attr bits already yield 0). Pinned with a regression test, not
   changed.

The real remaining gap was **ValidateAndApplyPropertyDescriptor (§10.1.6.3)**:
the native `__defineProperty_value` inserted the `$PropEntry` unconditionally, so
every invalid (re)definition SILENTLY SUCCEEDED instead of throwing a TypeError.

**Fix** (`src/codegen/object-runtime.ts`, `__defineProperty_value`): a preflight,
emitted after the receiver/flags are resolved and before the table insert, that
`__obj_find`s the existing entry and enforces §10.1.6.3 step order, throwing a
catchable TypeError (the same `emitWasiErrorConstructor("TypeError")` +
`ensureExnTag` + `throw` pattern `__defineProperties` already uses) on:

- current undefined + object non-extensible (`OBJ_FLAG_NONEXTENSIBLE`) → step 2;
- current non-configurable (`FLAG_CONFIGURABLE` clear) → step 4:
  - desc specifies `configurable: true`,
  - desc specifies an `enumerable` differing from current,
  - current is an accessor (data↔accessor conversion — this is the data path),
  - current non-writable (`FLAG_WRITABLE` clear): desc requests `writable: true`,
    OR desc supplies a value that is not SameValue with the current value.
    The value-change check uses the native `__object_is` (SameValue §7.2.10), so an
    identical re-define is correctly a no-op (not a throw). To reference `__object_is`
    from `__defineProperty_value`, the `__object_is` registration block was moved
    ahead of the define helpers in `ensureObjectRuntime` (it is `ctx.standalone`-gated
    and depends only on the union/string helpers resolved at the top of the pass — no
    dependency on the define helpers — so the move is behaviour-preserving;
    `Object.is` re-verified working after the move).

The "specified vs value" distinction uses the host flags f64 bits (3/4/5 =
writable/enumerable/configurable specified, 7 = hasValue) that the call site
already encodes. Host/gc mode is byte-identical (the preflight lives inside the
standalone-native `__defineProperty_value`; host uses the JS import).

`Reflect.defineProperty` is still refused standalone (#2046 S5 deferred), so the
throw cannot break Reflect's return-`false`-on-invalid contract yet; when #2046 S5
routes Reflect to this native it must catch the throw and return false (already
noted in #2046's file).

Tests: `tests/issue-2042-s4.test.ts` (11 — non-config redefine throws, config
redefine OK, non-writable value-change throws, identical re-define OK (SameValue),
config-flip throws, enum-flip throws, non-extensible-add throws, fresh define OK,
default-false attributes, explicit attributes preserved, configurable+non-writable
redefine OK). 34/34 across issue-2042{,-s3,-s4}; define/descriptor suites 58/58;
native-strings unaffected. tsc + prettier clean.

### Documented finding (NOT fixed here — overlaps #2187, deferred per tech-lead)

A SEPARATE dot-vs-bracket **dual-storage** bug on EMPTY `const o: any = {}` LOCALS:
`o.a = 7; o['a']` returns 0, and `Object.defineProperty(o, '<literalKey>', …)`
twice on such a local hits a residual `global index out of range -1`
("#2043-class") binary-emit error. Reduced repro:

```ts
const o: any = {};
o.a = 7;
return o["a"]; // → 0 (should be 7)
// and:
const o2: any = {};
Object.defineProperty(o2, "x", { value: 1, configurable: false });
Object.defineProperty(o2, "x", { value: 2 }); // → binary emit error
```

Root cause: dot-assignment / literal-key define on an empty object-literal local
routes through the widened-struct / compiled-property _sidecar_ fast path, which
is OUT OF SYNC with the `$Object` hash runtime that bracket-read, `in`,
`Object.keys`, and `getOwnPropertyDescriptor` consult. It does NOT reproduce on a
dynamic receiver (`function mk(): any { return {}; }`) or on an object that
already has a field (`{ a: 1 }`) — only the empty-literal-local + widened-struct
path. This is orthogonal to the runtime-helper ValidateAndApply semantics in this
slice.

Two pieces of it are carved out:

- The **`global index out of range -1` emit error** on a double literal-key
  redefine + the **bare-string→TypeError** at the `compileObjectDefineProperty`
  call site is **task #21** (`object-ops.ts`, separate PR — landed in parallel by
  another agent; do not duplicate here).
- The deeper **dot-vs-bracket sidecar/`$Object` reconciliation** (`o.a=7; o['a']`
  → 0) overlaps the `$Object` value-rep substrate sdev-strdispatch is editing for
  **#2187 (task #19)**; per tech-lead it is recorded here for a clean follow-up
  issue after #2187 lands, NOT fixed concurrently.

Issue stays `in-progress` for the #2187-overlapping dual-storage follow-up; the S4
runtime-helper redefinition semantics (this slice, task #20) are done.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `c57d3520fe` (2026-06-21).
