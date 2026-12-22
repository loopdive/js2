// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#4010 S3) Own-property **VISIBILITY** over the carrier bags — the four
 * reflective surfaces (`hasOwnProperty`/`Object.hasOwn`, `in`,
 * `getOwnPropertyDescriptor`, `Object.keys`/for-in/`getOwnPropertyNames`) made
 * able to see the own-property side table of a non-`$Object` receiver.
 *
 * ## Why this slice comes LAST, and what had to land first
 * #4010's ordering law:
 *
 * > Own-property VISIBILITY cannot ship before own-property DELETABILITY.
 *
 * That is a receipt, not a preference. #4055 v1 widened `__hasOwnProperty` /
 * `__object_hasOwn` to see the bag; every flip held, the PR was green, and the
 * `merge_group` parked it for **-684** host-free passes — 682 of the 713 losses
 * were `built-ins/**\/{name,length}.js`, 696 failing with *"descriptor should be
 * configurable"*. S2 (`carrier-bag-delete.ts`) made `delete` real on these
 * receivers, which removes the `configurable` wall; this module is the widening
 * that finally pays out against it.
 *
 * ## The -684 mechanism, isolated at last (it never was in #4055)
 * #4055's header records that three candidate mechanisms were measured and none
 * reproduced outside the full harness assembly. Measured here, standalone,
 * host-free, on current main:
 *
 * ```js
 * const f = Array.prototype.push;
 * f.name = "unlikelyValue";   // REFUSED by the read path (#2896 meta arm wins)
 * f.name;                     // => "push"      — looks correct
 * delete f.name;              // #2896 arm clears the meta bit
 * f.name;                     // => "unlikelyValue"   <- THE BAG KEPT IT
 * ```
 *
 * `__extern_set` had no builtin-fn arm, so a write to a **non-writable** builtin
 * `name`/`length` was silently deposited in the #3468 closure bag while the read
 * lane shadowed it. `propertyHelper.js` writes exactly that: `isWritable` does
 * `obj[name] = "unlikelyValue"` BEFORE `isConfigurable` does
 * `delete obj[name]; return !__hasOwnProperty(obj, name)`. Widen
 * `hasOwnProperty` over a bag polluted that way and `isConfigurable` answers
 * **false** for ~700 files whose descriptor is `configurable: true`. That is the
 * -684, exactly.
 *
 * The fix is at the SOURCE, not at the query: {@link buildBuiltinFnSetRefusalArm}
 * makes `__extern_set` refuse a key the #2896 metadata still owns — §10.1.9
 * OrdinarySet over an existing non-writable own data property is a no-op, so the
 * bag never sees the write. After `delete fn.name` the metadata is gone and an
 * assignment lands normally, which is also what the spec says.
 *
 * ## Composition — the helper answers FIRST, the bag only on a miss
 * Every wiring point preserves #4055 v2's pattern: the existing answer is
 * computed first and returned when it is affirmative; the bag is consulted
 * **only** where today's answer is "absent". So this can add a `true`, never
 * override one, and every receiver/key the old code answered for keeps its
 * answer bit-for-bit. The #2896 builtin-fn arms keep running first and
 * returning, so `{name,length}` on a builtin never reaches the bag.
 *
 * ## LOOKUP, never ENSURE
 * `__carrier_bag_of` uses the carrier-specific LOOKUP helper. A
 * *query* must never allocate a bag: merely asking whether a receiver has a
 * property would otherwise hand a later `__integrity_bag` consumer a carrier
 * that previously had none (the `carrier-bag-hasown.ts` rule).
 *
 * ## Tombstones come for free
 * `__obj_find`, `__obj_ordered` and `__obj_ordered_all` all skip
 * `FLAG_TOMBSTONE` entries, so a key deleted by S2 stays invisible to all four
 * surfaces. Nothing here re-implements delete semantics.
 *
 * ## What deliberately does NOT move
 * - **Date / RegExp** have no bag, so
 *   `__carrier_bag_of` answers null and every surface keeps its current answer.
 *   Native Error values now use their existing `$Error_struct.$props` slot;
 *   class-instance expandos use the identity-keyed instance substrate.
 * - **Builtin internals never leak into `keys`.** #4071 measured a -5 for
 *   letting closed-struct fields into `Object.keys` and reverted it. The bag is
 *   not a struct: it only ever holds keys a user assignment put there, so
 *   enumerating it cannot surface an internal field. The screen is structural,
 *   not a name-shape heuristic (#4086: `startsWith("__")` is NOT a safe screen).
 * - **`Object.defineProperty(fn, k, d)` still lands nowhere.** Widening gOPD
 *   does not make it lie: gOPD reads the same bag the define did not write, so
 *   an undefined descriptor stays undefined.
 * - **#4099's direction is the opposite one.** It is about `Object.keys`
 *   failing to EXCLUDE non-enumerables on `$Object` receivers; this includes
 *   bag entries, and honours `FLAG_ENUMERABLE` via `__obj_ordered` while
 *   `getOwnPropertyNames` uses `__obj_ordered_all`. Adjacent, not the same.
 *
 * ## Byte-neutrality
 * Reserved only when a carrier predicate exists (standalone/wasi — in gc/host
 * mode the `env::__extern_*` imports own the dynamic-property path), and every
 * placeholder body is the "nothing to add" answer, so a skipped fill degrades to
 * exactly today's behaviour instead of trapping.
 */
import {
  buildCarrierBagMarkerBody,
  buildCarrierBagOfBody,
  buildCarrierBagHasBody,
  type CarrierBagReadArm,
} from "../runtime/wasmgc/values/carrier-bag-read-bodies.js";
import type { Instr, ValType } from "../ir/types.js";
import type { CodegenContext } from "./context/types.js";
import { definedFuncAt, mintDefinedFunc, pushDefinedFunc } from "./func-space.js";
import { addFuncType } from "./registry/types.js";
import { ensureExternStrictEqHelper } from "./any-helpers.js"; // (#5268 review R2-1) key de-dup
import { fnIntrinsicKeyPhases } from "./object-model/object-own-key-order.js"; // (#6770 S3) function key order
import { CARRIER_BAG_HAS } from "./object-model/native-names.js"; // (#6770) leaf-shared name
import { neutralToGc } from "../wasm/physical/neutral-to-gc.js";

/** #3468 closure-own-property side table (`closure-props.ts`). */
const IS_CLOSURE_PROP_CARRIER = "__is_closure_prop_carrier";
const CLOSURE_BAG_LOOKUP = "__closure_bag_lookup";
/** #3537 array-expando side table (`vec-props.ts`). */
const IS_VEC_PROP_CARRIER = "__is_vec_prop_carrier";
const VEC_BAG_LOOKUP = "__vec_bag_lookup";
/**
 * (#4194) Instance expando side table (`instance-props.ts`). Instances share the
 * #3468 closure bag — it is keyed by `eqref` IDENTITY, not by closure type — so
 * the arm is `(instance predicate, closure lookup)`. The name is declared here
 * rather than imported to keep this module free of a back-edge to the one that
 * consumes {@link buildBagMarkerTestInstrs}.
 */
const IS_INSTANCE_EXPANDO_CARRIER = "__is_instance_expando_carrier";
/** (#4098) Native `$Error_struct.$props` carrier (`error-props.ts`). */
const IS_ERROR_PROP_CARRIER = "__is_error_prop_carrier";
const ERROR_PROP_BAG_LOOKUP = "__error_prop_bag_lookup";

/** `(externref obj) -> externref` — the receiver's bag as a screened `$Object`, or null. */
export const CARRIER_BAG_OF = "__carrier_bag_of";
/** `(externref obj, externref key) -> i32` — 1 iff the bag holds a live entry. */
export { CARRIER_BAG_HAS }; // (#6770) defined in object-model/native-names.ts
/** `(externref obj, externref key) -> externref` — descriptor, or **null = not handled**. */
export const CARRIER_BAG_GOPD = "__carrier_bag_gopd";
/** `(externref obj, externref vec, i32 includeNonEnum) -> i32` — 1 iff a bag existed. */
export const CARRIER_BAG_PUSH_KEYS = "__carrier_bag_push_keys";

/**
 * (#6651 H4) Bit 1 of the third parameter of `__carrier_bag_push_keys` and
 * `__vec_overlay_push_keys`: "push only SYMBOL keys". Bit 0 keeps its existing
 * `includeNonEnum` meaning, so every existing caller (which passes a bare 0/1)
 * is bit-for-bit unchanged and neither native's SIGNATURE moves — an important
 * property here, because both are reserved with a baked `call <idx>` before
 * they are filled, and a signature change would invalidate those.
 *
 * Why a mode bit rather than a second pair of natives: the symbol walk is the
 * SAME walk — same ordered `$PropMap`, same tombstone/marker/dedupe filters, in
 * the same §10.1.11 sequence order — differing only in which key kind it keeps.
 * Two copies would be two places for the next filter fix to have to land.
 */
export const KEY_MODE_SYMBOLS_ONLY = 2;

const EXT: ValType = { kind: "externref" };
const I32: ValType = { kind: "i32" };

/**
 * Reserve the four visibility natives as placeholder defined funcs so every
 * consumer (`__hasOwnProperty`, `__extern_has`, `__getOwnPropertyDescriptor`,
 * `__object_keys`, `__getOwnPropertyNames`, and the finalize-spliced vec
 * prologues) can bake a `call <idx>` long before the fill knows their bodies.
 * Append-only mint (no funcIdx shifts), idempotent, and a no-op unless a carrier
 * substrate was reserved.
 */
export function reserveCarrierBagVisibility(ctx: CodegenContext): void {
  if (ctx.funcMap.get(CARRIER_BAG_OF) !== undefined) return;
  const hasCarrier =
    ctx.funcMap.get(IS_CLOSURE_PROP_CARRIER) !== undefined ||
    ctx.funcMap.get(IS_VEC_PROP_CARRIER) !== undefined ||
    ctx.funcMap.get(IS_ERROR_PROP_CARRIER) !== undefined;
  if (!hasCarrier) return;

  const reserve = (name: string, params: ValType[], results: ValType[], placeholder: Instr[]): void => {
    const typeIdx = addFuncType(ctx, params, results, `$${name}_type`);
    const funcIdx = mintDefinedFunc(ctx);
    // Locals are assigned at FILL (they need `$Object`/`$PropMap` ref types that
    // are cheapest to resolve there); the placeholders below use none.
    pushDefinedFunc(ctx, funcIdx, { name, typeIdx, locals: [], body: placeholder, exported: false });
    ctx.funcMap.set(name, funcIdx);
  };

  reserve(CARRIER_BAG_OF, [EXT], [EXT], [{ op: "ref.null.extern" }]);
  reserve(CARRIER_BAG_HAS, [EXT, EXT], [I32], [{ op: "i32.const", value: 0 }]);
  reserve(CARRIER_BAG_GOPD, [EXT, EXT], [EXT], [{ op: "ref.null.extern" }]);
  reserve(CARRIER_BAG_PUSH_KEYS, [EXT, EXT, I32], [I32], [{ op: "i32.const", value: 0 }]);
}

/**
 * The additive tail for a site whose current answer is the literal "absent"
 * constant and whose params are `(0 = obj, 1 = key)`: `return
 * __carrier_bag_has(obj, key)`. Returns `[]` when the native was never reserved,
 * so the caller keeps its constant unchanged.
 */
export function buildBagHasFallback(ctx: CodegenContext): Instr[] {
  const idx = ctx.funcMap.get(CARRIER_BAG_HAS);
  if (idx === undefined) return [];
  return [{ op: "local.get", index: 0 }, { op: "local.get", index: 1 }, { op: "call", funcIdx: idx }, { op: "return" }];
}

/**
 * `[...bag consult, i32.const 0, return]` — the complete replacement for a
 * non-`$Object` arm that used to be the bare constant `0`. Params `(0 = obj,
 * 1 = key)`.
 */
export function bagHasElseAbsent(ctx: CodegenContext): Instr[] {
  return [...buildBagHasFallback(ctx), { op: "i32.const", value: 0 }, { op: "return" }];
}

/**
 * The whole `if (<cond already on the stack>) { <bag consult>; return 0 }`
 * instruction, so a five-line block in a god-file collapses to one call. Used by
 * `__hasOwnProperty` / `__object_hasOwn` / `__extern_has`, whose non-`$Object`
 * branch was `then: [i32.const 0, return]`.
 */
export function bagHasIfAbsent(ctx: CodegenContext): Instr {
  return { op: "if", blockType: { kind: "empty" }, then: bagHasElseAbsent(ctx) };
}

/**
 * `[<push bag keys into vecLocal>, local.get vecLocal, return]` — the complete
 * replacement for an arm that used to return the key vector as-is.
 */
export function bagKeysTail(
  ctx: CodegenContext,
  args: { vecLocal: number; includeNonEnum: boolean; objLocal?: number },
): Instr[] {
  return [...buildBagPushKeys(ctx, args), { op: "local.get", index: args.vecLocal }, { op: "return" }];
}

/** {@link bagKeysTail} wrapped in its enclosing `if` — see {@link bagHasIfAbsent}. */
export function bagKeysIf(
  ctx: CodegenContext,
  args: { vecLocal: number; includeNonEnum: boolean; objLocal?: number },
): Instr {
  return { op: "if", blockType: { kind: "empty" }, then: bagKeysTail(ctx, args) };
}

/**
 * `[...before, <bag gOPD consult>, ...after]` — one call for a descriptor site
 * that must keep an existing arm in front of the bag and its own miss behind it.
 */
export function bagGopdBetween(ctx: CodegenContext, tmp: number, before: Instr[], after: Instr[]): Instr[] {
  return [...before, ...buildBagGopdFallback(ctx, tmp), ...after];
}

/**
 * The additive tail for a gOPD site whose params are `(0 = obj, 1 = key)`:
 * consult the bag and return its descriptor only when the bag definitely holds
 * the key; otherwise fall through to the caller's own miss. `tmp` must be an
 * externref local of the enclosing native.
 */
export function buildBagGopdFallback(ctx: CodegenContext, tmp: number, keyLocal = 1): Instr[] {
  const idx = ctx.funcMap.get(CARRIER_BAG_GOPD);
  if (idx === undefined) return [];
  return [
    { op: "local.get", index: 0 },
    { op: "local.get", index: keyLocal },
    { op: "call", funcIdx: idx },
    { op: "local.tee", index: tmp },
    { op: "ref.is_null" },
    { op: "i32.eqz" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [{ op: "local.get", index: tmp }, { op: "return" }],
    },
  ];
}

/**
 * The additive tail for a key-enumeration site: push the receiver's bag keys
 * into `vecLocal`. `objLocal` defaults to param 0. `includeNonEnum` selects
 * `__obj_ordered_all` (getOwnPropertyNames) over `__obj_ordered`
 * (Object.keys / for-in).
 */
export function buildBagPushKeys(
  ctx: CodegenContext,
  args: { vecLocal: number; includeNonEnum: boolean; objLocal?: number; symbolsOnly?: boolean },
): Instr[] {
  const idx = ctx.funcMap.get(CARRIER_BAG_PUSH_KEYS);
  if (idx === undefined) return [];
  return [
    { op: "local.get", index: args.objLocal ?? 0 },
    { op: "local.get", index: args.vecLocal },
    { op: "i32.const", value: (args.includeNonEnum ? 1 : 0) | (args.symbolsOnly ? KEY_MODE_SYMBOLS_ONLY : 0) },
    { op: "call", funcIdx: idx },
    { op: "drop" },
  ];
}

/**
 * (#4194) `i32` on the stack: 1 iff the `$PropEntry` in `entryLocal` is the
 * #4098 **tombstone marker** — the self-referential entry `bag[k] === bag`.
 *
 * `instance-tombstones.ts:69-77` predicted this leak by name: *"Stage 3/4 must
 * filter `bag[k] === bag` when they wire the instance arm in, or the marker
 * leaks into `Object.keys` as a real entry."* This is that filter, in one place,
 * used by all three bag query natives below AND by `__instance_prop_get`.
 *
 * Applying it to closure and vec carriers too is safe *because* the marker is
 * unforgeable: a bag is unreachable from user source, so no program can store a
 * value `ref.eq` to it, and the filter can never hide a real entry.
 *
 * `entryLocal` must hold a NON-NULL `$PropEntry`; `bagLocal` its owning bag as
 * `externref`; `tmpAnyLocal` is a scratch `anyref` the caller owns. The
 * `ref.test eq` before the cast is not decoration: a stored value need not be an
 * `eq` type (a host externref is not), and `ref.cast eq` on one would TRAP
 * inside a helper that must never throw.
 */
export function buildBagMarkerTestInstrs(
  ctx: CodegenContext,
  args: { entryLocal: number; bagLocal: number; tmpAnyLocal: number },
): Instr[] {
  const propEntryTypeIdx = ctx.objectRuntimeTypes?.propEntryTypeIdx;
  if (propEntryTypeIdx === undefined) return [{ op: "i32.const", value: 0 }];
  return neutralToGc(buildCarrierBagMarkerBody(propEntryTypeIdx, args));
}

/**
 * (#4010 S3) `__extern_set`'s builtin-fn refusal — the fix for the -684
 * mechanism, at its SOURCE.
 *
 * `name` / `length` on a builtin function value are `writable: false`
 * (§10.2.x), so §10.1.9 OrdinarySet over them is a no-op. Before this, the write
 * fell through to the #3468 closure bag and sat there invisibly, which is what
 * turned a visibility widening into 696 *"descriptor should be configurable"*
 * failures. `__builtinfn_get_meta` returns non-null exactly while the metadata
 * property is live, so after `delete fn.name` the refusal correctly stops
 * applying and an assignment creates a fresh own property.
 *
 * Emitted at the head of `__extern_set`'s non-`$Object` arm, params
 * `(0 = obj, 1 = key, 2 = value)`. `[]` when the #2896 substrate is absent
 * (non-standalone), so host output is unchanged.
 */
export function buildBuiltinFnSetRefusalArm(ctx: CodegenContext): Instr[] {
  const bfnGetMetaIdx = ctx.funcMap.get("__builtinfn_get_meta");
  if (bfnGetMetaIdx === undefined) return [];
  const refuse: Instr[] =
    ctx.externSetResultGlobalIdx === undefined
      ? [{ op: "return" }]
      : [
          { op: "i32.const", value: 2 }, // #4504 SET_RESULT_REFUSED
          { op: "global.set", index: ctx.externSetResultGlobalIdx },
          { op: "return" },
        ];
  return [
    { op: "local.get", index: 0 },
    { op: "local.get", index: 1 },
    { op: "call", funcIdx: bfnGetMetaIdx },
    { op: "ref.is_null" },
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: refuse },
  ];
}

/**
 * Fill the four visibility natives at FINALIZE, once `__obj_find` /
 * `__obj_ordered` / `__obj_ordered_all` / `__getOwnPropertyDescriptor` /
 * `__objvec_push` and both carrier substrates are in `funcMap`. Leaves the
 * placeholders (the "nothing to add" answers) in place when a dependency is
 * missing.
 */
/**
 * (#5268 review R2-1) `if (<the key vector already holds `keyLocal`>) skip this
 * entry` — emitted inside `__carrier_bag_push_keys`' key loop, immediately
 * before the push.
 *
 * §10.1.11 OrdinaryOwnPropertyKeys produces a key LIST, and a list has no
 * duplicates. The caller has already pushed the carrier's STATIC own keys, so a
 * bag entry that merely re-describes one of them — which is what
 * `Object.defineProperty(o, <existing key>, …)` records, because a closed
 * struct field has no attribute slots of its own — must not be listed twice.
 *
 * Measured before this guard, on this tree AND on `origin/main`:
 * `Reflect.defineProperty({a:1,b:2}, "a", d)` made `Reflect.ownKeys(o)` read
 * `a,b,a` and `getOwnPropertyNames(o).length` 3. A SECOND define of the same
 * key did not grow it again — which is what identifies the defect as this
 * MERGE rather than the bag insert: the bag itself de-duplicates.
 *
 * Lives at module scope rather than inside the fill so `fillCarrierBagVisibility`
 * stays under the #3400 function budget. Returns `[]` when any dependency is
 * missing, so the loop keeps its previous shape rather than emitting a
 * half-guard.
 *
 * Branch depths inside the emitted `if`: 0 = that `if`, 1 = the scan loop,
 * 2 = the scan block, 3 = the marker `if` this is nested in, 4 = the key loop —
 * so `br 4` is "continue the key loop", and the caller's index is stepped first.
 */
export function buildBagKeyDedupeSkip(d: {
  externLengthIdx: number | undefined;
  externGetIdxIdx: number | undefined;
  strictEqIdx: number | undefined;
  vecParam: number;
  keyLocal: number;
  seenILocal: number;
  seenNLocal: number;
  outerIndexLocal: number;
  /**
   * (#6651 H4) Branch depth of the "skip this entry" target, counted from the
   * innermost emitted `if`. Default 4 = the bag walk's own key LOOP, which is a
   * `loop` label, so branching there RE-ENTERS the iteration — which is why
   * `stepIndex` then has to advance the cursor by hand or the walk spins.
   *
   * The overlay walk needs a different number AND the opposite step behaviour:
   * its target is an enclosing `if`/`block`, so leaving it falls through to the
   * loop's own increment and a manual step would skip an entry. Getting that
   * pairing wrong is silent — an infinite loop or a dropped key, never a
   * validation error — so the two knobs travel together.
   */
  continueDepth?: number;
  /** Advance `outerIndexLocal` before branching. See {@link continueDepth}. */
  stepIndex?: boolean;
}): Instr[] {
  const { externLengthIdx, externGetIdxIdx, strictEqIdx } = d;
  if (externLengthIdx === undefined || externGetIdxIdx === undefined || strictEqIdx === undefined) return [];
  return [
    { op: "local.get", index: d.vecParam },
    { op: "call", funcIdx: externLengthIdx },
    { op: "i32.trunc_sat_f64_s" },
    { op: "local.set", index: d.seenNLocal },
    { op: "i32.const", value: 0 },
    { op: "local.set", index: d.seenILocal },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: d.seenILocal },
            { op: "local.get", index: d.seenNLocal },
            { op: "i32.ge_s" },
            { op: "br_if", depth: 1 },
            { op: "local.get", index: d.vecParam },
            { op: "local.get", index: d.seenILocal },
            { op: "f64.convert_i32_s" },
            { op: "call", funcIdx: externGetIdxIdx },
            { op: "local.get", index: d.keyLocal },
            { op: "call", funcIdx: strictEqIdx },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                ...((d.stepIndex ?? true)
                  ? ([
                      { op: "local.get", index: d.outerIndexLocal },
                      { op: "i32.const", value: 1 },
                      { op: "i32.add" },
                      { op: "local.set", index: d.outerIndexLocal },
                    ] satisfies Instr[])
                  : []),
                { op: "br", depth: d.continueDepth ?? 4 },
              ],
            },
            { op: "local.get", index: d.seenILocal },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: d.seenILocal },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
  ];
}

export function fillCarrierBagVisibility(ctx: CodegenContext): void {
  const bagOfIdx = ctx.funcMap.get(CARRIER_BAG_OF);
  if (bagOfIdx === undefined) return;
  const types = ctx.objectRuntimeTypes;
  if (!types) return;
  const { objectTypeIdx, propMapTypeIdx, propEntryTypeIdx } = types;
  const objFindIdx = ctx.funcMap.get("__obj_find");
  const objOrderedIdx = ctx.funcMap.get("__obj_ordered");
  const objOrderedAllIdx = ctx.funcMap.get("__obj_ordered_all");
  // (#6651 H4) Optional: registered only in a module whose type space has a
  // `$Symbol`. Absent ⇒ no symbol key can exist ⇒ the fallback walk finds none.
  const objOrderedSymbolsIdx = ctx.funcMap.get("__obj_ordered_symbols");
  const gopdIdx = ctx.funcMap.get("__getOwnPropertyDescriptor");
  const objVecPushIdx = ctx.funcMap.get("__objvec_push");
  if (
    objFindIdx === undefined ||
    objOrderedIdx === undefined ||
    objOrderedAllIdx === undefined ||
    gopdIdx === undefined ||
    objVecPushIdx === undefined
  ) {
    return;
  }
  // (#5268 review R2-1) The de-dup pieces for the key push below. All three are
  // optional: without them the loop keeps its previous (duplicating) shape
  // rather than emitting a half-guard.
  const externLengthIdx = ctx.funcMap.get("__extern_length");
  const externGetIdxIdx = ctx.funcMap.get("__extern_get_idx");
  const strictEqIdx = ensureExternStrictEqHelper(ctx);

  const setFn = (name: string, locals: { name: string; type: ValType }[], body: Instr[]): void => {
    const idx = ctx.funcMap.get(name);
    if (idx === undefined) return;
    const fn = definedFuncAt(ctx, idx);
    if (!fn) return;
    fn.locals = locals;
    fn.body = body;
  };

  // ── __carrier_bag_of(obj) -> externref ──────────────────────────────────
  // `if (<predicate>) { bag = <lookup>(obj); return bag is $Object ? bag : null }`
  // per substrate, then null. The `ref.test $Object` is not decoration: a bag is
  // a `__new_plain_object` product today, but a bare `ref.cast` in the consumers
  // would turn any future substrate change into a trap inside helpers that must
  // never throw (#3468 S1 discipline). Screening once here keeps all three
  // consumers cast-safe.
  {
    const arm = (isName: string, lookupName: string): CarrierBagReadArm => {
      const isIdx = ctx.funcMap.get(isName);
      const lookupIdx = ctx.funcMap.get(lookupName);
      return { predicate: isIdx, lookup: lookupIdx };
    };
    const closureArm = arm(IS_CLOSURE_PROP_CARRIER, CLOSURE_BAG_LOOKUP);
    const vecArm = arm(IS_VEC_PROP_CARRIER, VEC_BAG_LOOKUP);
    // (#4194) Instances read the SAME (identity-keyed) closure bag. #4098's
    // header warns this arm is "inert alone" — it ships in the same change as
    // the write path (`instance-props.ts` S1/S2), never on its own.
    const instanceArm = arm(IS_INSTANCE_EXPANDO_CARRIER, CLOSURE_BAG_LOOKUP);
    // (#4098) Error's bag is the existing `$props` slot, not the identity-keyed
    // closure side table. Only user-created entries live there, so widening
    // visibility cannot fabricate `$Error_struct` internals.
    const errorArm = arm(IS_ERROR_PROP_CARRIER, ERROR_PROP_BAG_LOOKUP);
    const body = buildCarrierBagOfBody({
      objectTypeIdx,
      closure: closureArm,
      vec: vecArm,
      instance: instanceArm,
      error: errorArm,
    });
    if (body === undefined) return;
    setFn(CARRIER_BAG_OF, [{ name: "bag", type: EXT }], neutralToGc(body));
  }

  /** `bag = __carrier_bag_of(obj); if (bag == null) <miss>;` */
  const loadBag = (bagLocal: number, miss: Instr[]): Instr[] => [
    { op: "local.get", index: 0 },
    { op: "call", funcIdx: bagOfIdx },
    { op: "local.tee", index: bagLocal },
    { op: "ref.is_null" },
    { op: "if", blockType: { kind: "empty" }, then: miss },
  ];
  /** `__obj_find(cast<$Object>(bag), key)` — bag already screened by `__carrier_bag_of`. */
  const findInBag = (bagLocal: number, keyLocal: number): Instr[] => [
    { op: "local.get", index: bagLocal },
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: objectTypeIdx },
    { op: "local.get", index: keyLocal },
    { op: "call", funcIdx: objFindIdx },
  ];

  // ── __carrier_bag_has(obj, key) -> i32 ──────────────────────────────────
  // (#4194) The #4098 tombstone marker is a LIVE entry, so it must be filtered
  // explicitly or `delete o.f` would leave `"f" in o` answering true.
  setFn(
    CARRIER_BAG_HAS,
    [
      { name: "bag", type: EXT },
      { name: "e", type: { kind: "ref_null", typeIdx: propEntryTypeIdx } },
      { name: "v", type: { kind: "anyref" } },
    ],
    neutralToGc(
      buildCarrierBagHasBody({
        objectTypeIdx,
        bagOfIdx,
        objFindIdx,
        markerPropEntryTypeIdx: ctx.objectRuntimeTypes?.propEntryTypeIdx,
      }),
    ),
  );

  // ── __carrier_bag_gopd(obj, key) -> externref (null = NOT HANDLED) ──────
  // Presence is checked BEFORE delegating so "not handled" stays distinguishable
  // from "handled, and the property is absent" — the same reason
  // `__carrier_bag_delete` is tri-state. Collapsing the two would let this
  // shadow the #2896 / #3251-overlay descriptors that legitimately answer for a
  // key the bag does not hold.
  setFn(
    CARRIER_BAG_GOPD,
    [
      { name: "bag", type: EXT },
      { name: "e", type: { kind: "ref_null", typeIdx: propEntryTypeIdx } },
      { name: "v", type: { kind: "anyref" } },
    ],
    [
      ...loadBag(2, [{ op: "ref.null.extern" }, { op: "return" }]),
      ...findInBag(2, 1),
      { op: "local.tee", index: 3 },
      { op: "ref.is_null" },
      { op: "if", blockType: { kind: "empty" }, then: [{ op: "ref.null.extern" }, { op: "return" }] },
      // (#4194) A tombstone marker is "not handled", not "present with a
      // self-referential value" — otherwise gOPD would describe the marker.
      ...buildBagMarkerTestInstrs(ctx, { entryLocal: 3, bagLocal: 2, tmpAnyLocal: 4 }),
      { op: "if", blockType: { kind: "empty" }, then: [{ op: "ref.null.extern" }, { op: "return" }] },
      { op: "local.get", index: 2 },
      { op: "local.get", index: 1 },
      { op: "call", funcIdx: gopdIdx },
    ],
  );

  // ── __carrier_bag_push_keys(obj, vec, includeNonEnum) -> i32 ────────────
  // `__obj_ordered` (enumerable-only) and `__obj_ordered_all` both return a
  // COMPACTED `$PropMap` in OrdinaryOwnPropertyKeys order, with tombstones
  // already dropped and trailing nulls — so this is the same loop
  // `__object_keys` runs: break at the first null, push `entry.key`.
  fillCarrierBagPushKeys({
    ctx,
    setFn,
    loadBag,
    objectTypeIdx,
    propMapTypeIdx,
    propEntryTypeIdx,
    objOrderedIdx,
    objOrderedAllIdx,
    objOrderedSymbolsIdx,
    objVecPushIdx,
    externLengthIdx,
    externGetIdxIdx,
    strictEqIdx,
  });
}

/**
 * (#6651 H4) `__carrier_bag_push_keys`' body, lifted out of
 * {@link fillCarrierBagVisibility} VERBATIM.
 *
 * The move is mechanical, and was verified as such rather than asserted: the
 * 34-module byte-identity corpus is sha-identical on BOTH lanes across the
 * extraction, so the 1,732-row neighbourhood sweep measured on the
 * pre-extraction tree still applies to this one.
 *
 * Why it moved at all: adding the key-KIND mode took the host function from
 * 291 to 352 lines, past the #3400 / R-FUNC 300-line budget. Splitting is that
 * gate's first-choice remedy and a `func-budget-allow:` grant only its
 * fallback, and this block was already the one self-contained `setFn` in the
 * function — so the split costs nothing but a parameter object.
 */
function fillCarrierBagPushKeys(d: {
  ctx: CodegenContext;
  setFn: (name: string, locals: { name: string; type: ValType }[], body: Instr[]) => void;
  loadBag: (bagLocal: number, miss: Instr[]) => Instr[];
  objectTypeIdx: number;
  propMapTypeIdx: number;
  propEntryTypeIdx: number;
  objOrderedIdx: number;
  objOrderedAllIdx: number;
  objOrderedSymbolsIdx: number | undefined;
  objVecPushIdx: number;
  externLengthIdx: number | undefined;
  externGetIdxIdx: number | undefined;
  strictEqIdx: number | undefined;
}): void {
  const {
    ctx,
    setFn,
    loadBag,
    objectTypeIdx,
    propMapTypeIdx,
    propEntryTypeIdx,
    objOrderedIdx,
    objOrderedAllIdx,
    objOrderedSymbolsIdx,
    objVecPushIdx,
    externLengthIdx,
    externGetIdxIdx,
    strictEqIdx,
  } = d;
  const BAG = 3;
  const ARR = 4;
  const CAP = 5;
  const I = 6;
  const E = 7;
  const V = 8; // (#4194) marker-test scratch
  const KEY = 9; // (#5268 review R2-1) the bag key, held across the de-dup scan
  const SEEN_I = 10;
  const SEEN_N = 11;
  const PHASE = 12; // (#6770 S3)
  const IS_FN = 13;
  const phases = fnIntrinsicKeyPhases(ctx, {
    phaseLocal: PHASE,
    fnLocal: IS_FN,
    entryLocal: E,
    propEntryTypeIdx,
  }) ?? {
    init: [{ op: "i32.const", value: 2 } as Instr, { op: "local.set", index: PHASE } as Instr],
    keep: [{ op: "i32.const", value: 1 } as Instr],
    next: [{ op: "br", depth: 1 } as Instr],
  };
  const orderedCall = (idx: number): Instr[] => [
    { op: "local.get", index: BAG },
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: objectTypeIdx },
    { op: "call", funcIdx: idx },
    { op: "local.set", index: ARR },
  ];
  /**
   * (#6651 H4) `i32`: 1 iff this entry's key kind matches the requested mode.
   * DEFAULT mode answers a constant 1 — so the emitted condition for every
   * pre-existing caller folds to the old unconditional one and the string-key
   * surfaces (`__getOwnPropertyNames`, `__object_keys`) are byte-unchanged.
   *
   * The test is `ref.test $Symbol` on `$PropEntry.key` (an `anyref` that holds
   * either an `$AnyString` or a `$Symbol`, per the #2866 key channel). A
   * POSITIVE test, not `!ref.test $AnyString`: a module with no `$Symbol` type
   * registered has no symbol keys at all, and that case then falls out as a
   * constant 0 instead of needing a separate guard.
   */
  const bagKeyKindKeep: Instr[] = [
    { op: "local.get", index: 2 },
    { op: "i32.const", value: KEY_MODE_SYMBOLS_ONLY },
    { op: "i32.and" },
    {
      op: "if",
      blockType: { kind: "val", type: I32 },
      then:
        ctx.symbolTypeIdx >= 0
          ? [
              { op: "local.get", index: E },
              { op: "ref.as_non_null" },
              { op: "struct.get", typeIdx: propEntryTypeIdx, fieldIdx: 0 },
              { op: "ref.test", typeIdx: ctx.symbolTypeIdx },
            ]
          : [{ op: "i32.const", value: 0 }],
      else: [{ op: "i32.const", value: 1 }],
    },
  ];
  setFn(
    CARRIER_BAG_PUSH_KEYS,
    [
      { name: "bag", type: EXT },
      { name: "arr", type: { kind: "ref_null", typeIdx: propMapTypeIdx } },
      { name: "cap", type: I32 },
      { name: "i", type: I32 },
      { name: "e", type: { kind: "ref_null", typeIdx: propEntryTypeIdx } },
      { name: "v", type: { kind: "anyref" } },
      { name: "key", type: EXT },
      { name: "seenI", type: I32 },
      { name: "seenN", type: I32 },
      { name: "phase", type: I32 },
      { name: "isFn", type: I32 },
    ],
    [
      ...loadBag(BAG, [{ op: "i32.const", value: 0 }, { op: "return" }]),
      // (#6651 H4) Key KIND selects the walker; enumerability only refines the
      // string one. `__obj_ordered` / `__obj_ordered_all` walk STRING keys —
      // a symbol entry is not in either sequence, so the symbols-only mode
      // needs `__obj_ordered_symbols` (#2866 slice 3) rather than a filter
      // over the string walk. Measured the wrong way round first: a
      // symbols-only screen over `__obj_ordered_all` pushed nothing at all.
      { op: "local.get", index: 2 },
      { op: "i32.const", value: KEY_MODE_SYMBOLS_ONLY },
      { op: "i32.and" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: orderedCall(objOrderedSymbolsIdx ?? objOrderedAllIdx),
        else: [
          { op: "local.get", index: 2 },
          { op: "i32.const", value: 1 },
          { op: "i32.and" },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: orderedCall(objOrderedAllIdx),
            else: orderedCall(objOrderedIdx),
          },
        ],
      },
      { op: "local.get", index: ARR },
      { op: "ref.as_non_null" },
      { op: "array.len" },
      { op: "local.set", index: CAP },
      // (#6770 S3) a function's `length`/`name` entries lead — see fnIntrinsicKeyPhases
      ...phases.init,
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          {
            op: "loop",
            blockType: { kind: "empty" },
            body: [
              { op: "i32.const", value: 0 },
              { op: "local.set", index: I },
              {
                op: "block",
                blockType: { kind: "empty" },
                body: [
                  {
                    op: "loop",
                    blockType: { kind: "empty" },
                    body: [
                      { op: "local.get", index: I },
                      { op: "local.get", index: CAP },
                      { op: "i32.ge_s" },
                      { op: "br_if", depth: 1 },
                      { op: "local.get", index: ARR },
                      { op: "ref.as_non_null" },
                      { op: "local.get", index: I },
                      { op: "array.get", typeIdx: propMapTypeIdx },
                      { op: "local.tee", index: E },
                      { op: "ref.is_null" },
                      { op: "br_if", depth: 1 },
                      // (#4194) skip the #4098 tombstone marker — a deleted declared
                      // field must not reappear as an own key of the bag.
                      ...buildBagMarkerTestInstrs(ctx, { entryLocal: E, bagLocal: BAG, tmpAnyLocal: V }),
                      { op: "i32.eqz" },
                      // (#6651 H4) …AND the key-kind screen. Folded into the marker
                      // `if`'s condition rather than added as a `br_if` or an extra
                      // wrapping `if` on purpose: `buildBagKeyDedupeSkip` below bakes
                      // LITERAL branch depths (0=its own if … 4=the key loop), so one
                      // more enclosing block would silently retarget its `br 4` and
                      // turn the de-dup `continue` into something else. Widening this
                      // condition leaves every depth exactly where it was.
                      ...bagKeyKindKeep,
                      { op: "i32.and" },
                      ...phases.keep,
                      { op: "i32.and" },
                      {
                        op: "if",
                        blockType: { kind: "empty" },
                        then: [
                          { op: "local.get", index: E },
                          { op: "ref.as_non_null" },
                          { op: "struct.get", typeIdx: propEntryTypeIdx, fieldIdx: 0 },
                          { op: "extern.convert_any" },
                          { op: "local.set", index: KEY },
                          // (#5268 review R2-1) §10.1.11 OrdinaryOwnPropertyKeys is a
                          // key LIST, and a list has no duplicates. The caller has
                          // already pushed the carrier's STATIC own keys, so a bag
                          // entry that merely re-describes one of them — which is what
                          // `Object.defineProperty(o, <existing key>, …)` records,
                          // because a closed struct field has no attribute slots —
                          // must not be listed a second time.
                          //
                          // Measured before this guard, on this tree AND on
                          // `origin/main`: `Reflect.defineProperty({a:1,b:2}, "a", d)`
                          // made `Reflect.ownKeys(o)` read `a,b,a` and
                          // `getOwnPropertyNames(o).length` 3. A second define of the
                          // same key did NOT grow it again, which is what identifies
                          // the defect as this MERGE rather than the bag insert (the
                          // bag itself de-duplicates).
                          ...buildBagKeyDedupeSkip({
                            externLengthIdx,
                            externGetIdxIdx,
                            strictEqIdx,
                            vecParam: 1,
                            keyLocal: KEY,
                            seenILocal: SEEN_I,
                            seenNLocal: SEEN_N,
                            outerIndexLocal: I,
                          }),
                          { op: "local.get", index: 1 }, // vec
                          { op: "local.get", index: KEY },
                          { op: "call", funcIdx: objVecPushIdx },
                        ],
                      },
                      { op: "local.get", index: I },
                      { op: "i32.const", value: 1 },
                      { op: "i32.add" },
                      { op: "local.set", index: I },
                      { op: "br", depth: 0 },
                    ],
                  },
                ],
              },
              ...phases.next,
            ],
          },
        ],
      },
      { op: "i32.const", value: 1 },
    ],
  );
}
