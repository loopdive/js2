// #5377 — `i.constructor === C` for a compiled class instance read through an
// any-typed receiver.
//
// Measured before this change (single-module lane, `.tmp/step1.mts`):
//
//   backing                          `i.constructor` answered   `=== C`
//   struct-backed  `class P {}`      %Object%                   0
//   host-backed    `class B extends Array {}`  the synthetic Sub  0
//
// Two different defects, one per backing, and neither value is the one the
// compiled `C` identifier resolves to:
//
//   - struct-backed: `__extern_get`'s ordinary-fields arm answers `%Object%`
//     for any WasmGC data struct, and a class instance IS one.
//   - host-backed: the instance is a real host object whose `[[Prototype]]` is
//     a SYNTHETIC `class Sub extends Parent {}` minted by `__set_subclass_proto`
//     and cached by class NAME (#1455/#1933). Nothing mapped it back.
//
// The fix records instance → class-object by IDENTITY (never by name — #5280
// is what name keying costs) and answers `constructor` with the class object's
// host mirror, which `_hostStrictEqual` unwraps to the same raw struct the bare
// `C` identifier resolves to.
//
// Why it lands together with #5373's fourth site (the member READ
// `const f = x.toString`): jsbi's `__toPrimitive` / `__isBigInt` / `BigInt` all
// open with `x.constructor === JSBI`. With that false, fixing the read path
// ALONE makes `i.valueOf` resolve to jsbi's deliberately-throwing `valueOf` —
// 9 measured `built-ins/Temporal/Instant/**` rows. With the identity fix in
// place the short-circuit fires first, exactly as it does in node.

import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#5377 a compiled class instance answers its own class object for `constructor`", () => {
  itAnswersAsNode([
    [
      "the single-module lane answers node",
      {
        "/main.js": `import { mkP, mkB, pvStructTyped, pvHostTyped, pvStructAny, pvHostAny, pvStructProtoAny, pvHostProtoAny, pvStructInstanceofAny, pvHostInstanceofAny, pvStructTypeofCtor, pvHostTypeofCtor, pvHostReadToString, pvHostReadValueOf, pvStructReadToString, pvJsbiShortCircuit, pvJsbiShortCircuitPlain } from "./provider";

function anyCtor(x) { return x.constructor; }
function anySameCtor(a, b) { return a.constructor === b.constructor ? 1 : 0; }
function anyReadCall(x) { const f = x.toString; if (!f) { return "ABSENT"; } return String(f.call(x)); }

export function pStructTyped() { return pvStructTyped(); }
export function pHostTyped() { return pvHostTyped(); }
export function pStructAny() { return pvStructAny(); }
export function pHostAny() { return pvHostAny(); }
export function pStructProtoAny() { return pvStructProtoAny(); }
export function pHostProtoAny() { return pvHostProtoAny(); }
export function pStructInstanceofAny() { return pvStructInstanceofAny(); }
export function pHostInstanceofAny() { return pvHostInstanceofAny(); }
export function pStructTypeofCtor() { return pvStructTypeofCtor(); }
export function pHostTypeofCtor() { return pvHostTypeofCtor(); }
export function pHostReadToString() { return pvHostReadToString(); }
export function pHostReadValueOf() { return pvHostReadValueOf(); }
export function pStructReadToString() { return pvStructReadToString(); }
export function pJsbiShortCircuit() { return pvJsbiShortCircuit(); }
export function pJsbiShortCircuitPlain() { return pvJsbiShortCircuitPlain(); }

// Stability of the read itself: two reads of the same instance's constructor,
// and two instances of the same class, must agree.
export function pStructStable() { return anySameCtor(mkP(), mkP()); }
export function pHostStable() { return anySameCtor(mkB(), mkB()); }
// …and two DIFFERENT classes must not.
export function pCrossClass() { return anySameCtor(mkP(), mkB()); }

// Plain controls — an ordinary object and a plain array keep %Object% / %Array%.
export function cPlainObjectCtor() { return anyCtor({ a: 1 }) === Object ? 1 : 0; }
export function cPlainArrayCtor() { return anyCtor([1, 2, 3]) === Array ? 1 : 0; }
export function cPlainArrayRead() { return anyReadCall([1, 2, 3]); }`,
        "/provider.js": `class P {
  constructor(v) { this.v = v; }
  toString() { return "P(" + this.v + ")"; }
  valueOf() { return 7; }
}
class B extends Array {
  constructor(n) { super(n); this.tag = "b"; }
  toString(radix) { return "B(" + this.length + ":" + radix + ")"; }
  valueOf() { return 42; }
}
export function mkP() { return new P(1); }
export function mkB() { const b = new B(3); b[0] = 1; b[1] = 2; b[2] = 3; return b; }
export function pvStructTyped() { const i = new P(1); return i.constructor === P ? 1 : 0; }
export function pvHostTyped() { const i = new B(3); return i.constructor === B ? 1 : 0; }
export function pvStructAny() { return eq(readCtor(new P(1)), P); }
export function pvHostAny() { return eq(readCtor(new B(3)), B); }
export function pvStructProtoAny() { return anyProtoIsP(new P(1)); }
export function pvHostProtoAny() { return anyProtoIsB(new B(3)); }
export function pvStructInstanceofAny() { return anyInstanceofP(new P(1)); }
export function pvHostInstanceofAny() { return anyInstanceofB(new B(3)); }
export function pvStructTypeofCtor() { const i = new P(1); return typeof anyCtor(i); }
export function pvHostTypeofCtor() { const i = new B(3); return typeof anyCtor(i); }
// The read shape jsbi takes verbatim.
export function pvHostReadToString() { const i = new B(3); return anyReadCall(i); }
export function pvHostReadValueOf() { const i = new B(3); return anyReadValueOf(i); }
export function pvStructReadToString() { const i = new P(1); return anyReadCall(i); }
// jsbi's own short-circuit, transcribed.
export function pvJsbiShortCircuit() { const i = new B(3); return toPrimLikeJsbi(i); }
export function pvJsbiShortCircuitPlain() { return toPrimLikeJsbi({ valueOf: function () { return 5; } }); }

function anyCtor(x) { return x.constructor; }
function readCtor(i) { return i.constructor; }
function readProto(i) { return Object.getPrototypeOf(i); }
function eq(a, b) { return a === b ? 1 : 0; }
function anyProtoIsP(x) { return eq(readProto(x), P.prototype); }
function anyProtoIsB(x) { return eq(readProto(x), B.prototype); }
function anyInstanceofP(x) { return x instanceof P ? 1 : 0; }
function anyInstanceofB(x) { return x instanceof B ? 1 : 0; }
function anyReadCall(x) { const f = x.toString; if (!f) { return "ABSENT"; } return String(f.call(x)); }
function anyReadValueOf(x) { const f = x.valueOf; if (!f) { return "ABSENT"; } return String(f.call(x)); }
function toPrimLikeJsbi(x) {
  if (typeof x !== "object") { return "NOTOBJ"; }
  if (x.constructor === B) { return "SHORTCIRCUIT"; }
  const v = x.valueOf;
  if (v) { const r = v.call(x); if (typeof r !== "object") { return String(r); } }
  const t = x.toString;
  if (t) { const r = t.call(x); if (typeof r !== "object") { return String(r); } }
  return "NOPRIM";
}`,
      },
      {},
    ],
  ]);
});
