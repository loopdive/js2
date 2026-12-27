// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#3603 S1, root cause B) Write-back for `__make_iterable` vec mirrors.
// Host-side only; emits zero Wasm and changes no compiled bytes.
//
// ── The defect this closes ─────────────────────────────────────────────────
//
// `__make_iterable`'s `convertToJS` materialises a WasmGC vec struct into a
// REAL JS array so native host APIs (`Array.prototype.*`, spread, JSON, Map/Set)
// see an array, and it REFRESHES that array FROM the vec on every crossing
// (#3368, so ECMAScript array identity survives assignment through `any` slots).
// Reads are therefore correct — but any host-side MUTATION of the mirror is
// silently dropped: the vec never learns about it and the next crossing
// overwrites the mirror.
//
// So `Array.prototype.push` applied to a compiled array THROUGH the host is a
// SILENT NO-OP. Both dispatch shapes are affected, and they share this one
// cause (traced through the import bridge, not inferred):
//
//   Array.prototype.push.call(a, x)   → __extern_method_call(push, "call", [mirror, x])
//   __push(a, x)  (uncurryThis)       → __call_function(boundCall, null, [mirror, x])
//
// That is precisely why test262's `propertyHelper.js` is vacuous on the JS-host
// lane: it accumulates through
// `var __push = Function.prototype.call.bind(Array.prototype.push)`, so
// `failures.length` stays 0, the terminal
// `assert(false, __join(failures, '; '))` never fires, and `verifyProperty`
// returns `true` for ANY expectation.
//
// ── The mechanism ──────────────────────────────────────────────────────────
//
// `registerVecMirror` records mirror → vec when `__make_iterable` builds one.
// The host-call bridges then BRACKET their dispatch with
// `snapshotVecMirrors` / `reconcileVecMirrors`: length changes are replayed
// using `__vec_pop` / `__vec_push`, while same-length element changes use the
// gated `__vec_set_elem` export. Both paths are transactional: a rejected
// write rolls the vec back and leaves the mirror dirty for a later retry.
//
// ── Deliberate limitations (not oversights) ────────────────────────────────
//
//  * A mirror-bearing host crossing performs an O(n) element comparison. The
//    overwhelmingly common no-mirror path still allocates nothing and only
//    performs the existing WeakMap probes. `__vec_set_elem` is emitted when
//    dynamic mirror→Wasm unwrapping is reachable; unsupported element carriers
//    remain dirty rather than being reported as synchronized.
//  * If the vec's OWN length also moved during the call (the callee re-entered
//    Wasm and mutated the same vec), the two edits cannot be ordered, so
//    reconciliation is SKIPPED rather than guessed at — Wasm-side state wins,
//    which is the pre-#3603 behaviour.

// ── Intrinsic capture — REQUIRED, not defensive style ──────────────────────
//
// This registry is a real `WeakMap`, and test262 MUTATES HOST INTRINSICS.
// `propertyHelper.js`'s `verifyProperty` is DESTRUCTIVE by design: its
// `isConfigurable` probe does `delete obj[name]`. So
// `test/built-ins/WeakMap/prototype/get/get.js` — which calls
// `verifyProperty(WeakMap.prototype, "get", …)` — DELETES
// `WeakMap.prototype.get` out from under the whole realm. Any later
// `_vecMirrorSource.get(…)` then throws
// `TypeError: _vecMirrorSource.get is not a function`, turning an unrelated
// passing test into a failure.
//
// That is not hypothetical: it was measured on merge_group 30179758665 as a
// real regression caused by this module (1 file), and it is exactly the trap
// #3603 already documents — "verifyProperty is destructive … the host lane
// shares real host builtins across in-process runs".
//
// Capturing the methods at MODULE LOAD (before any test body runs) and
// invoking them through a captured `Reflect.apply` makes this module immune:
// no property lookup on `WeakMap.prototype`, and no lookup of `.call` on the
// method either, at call time.
const _apply = Reflect.apply;
const _wmGet = WeakMap.prototype.get;
const _wmSet = WeakMap.prototype.set;
const _objectIs = Object.is;

/** mirror JS array → the WasmGC vec struct it was materialised from. */
const _vecMirrorSource = new WeakMap<object, unknown>();
const _vecMirrorElements = new WeakMap<object, unknown[]>();

/** `map.get(key)` that cannot be broken by a test deleting `WeakMap.prototype.get`. */
function _mirrorGet(key: object): unknown {
  return _apply(_wmGet, _vecMirrorSource, [key]);
}

function _mirrorElementsGet(key: object): unknown[] | undefined {
  return _apply(_wmGet, _vecMirrorElements, [key]) as unknown[] | undefined;
}

function _mirrorElementsSet(key: object, value: unknown[]): void {
  _apply(_wmSet, _vecMirrorElements, [key, value]);
}

/**
 * The vec a mirror was materialised from, or `undefined` when `v` is not a
 * mirror. Used to reverse a nested vec element back to its struct before it is
 * pushed into a vec.
 */
export function vecForMirror(v: unknown): unknown {
  if (v == null || typeof v !== "object") return undefined;
  return _mirrorGet(v as object);
}

/** Save the mirror contents last known to match its Wasm vec. */
export function recordVecMirrorElements(v: unknown): void {
  if (v == null || typeof v !== "object") return;
  const value = v as { length?: unknown; [index: number]: unknown };
  if (typeof value.length !== "number" || value.length < 0) return;
  const length = value.length >>> 0;
  if (length !== value.length) return;
  const snapshot = new Array<unknown>(length);
  for (let i = 0; i < length; i++) snapshot[i] = value[i];
  _mirrorElementsSet(v, snapshot);
}

/** Whether host code changed a registered mirror since its last vec sync. */
export function vecMirrorElementsChanged(v: unknown): boolean {
  if (v == null || typeof v !== "object") return false;
  const value = v as { length?: unknown; [index: number]: unknown };
  const snapshot = _mirrorElementsGet(v);
  if (snapshot === undefined || typeof value.length !== "number" || value.length !== snapshot.length) return true;
  for (let i = 0; i < snapshot.length; i++) {
    if (!_objectIs(value[i], snapshot[i])) return true;
  }
  return false;
}
