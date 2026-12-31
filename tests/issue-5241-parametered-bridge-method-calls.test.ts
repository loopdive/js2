// #5241 — a compiled-class method reached through the host bridge on an
// `any`-typed receiver must CALL, not answer `undefined`.
//
// ROOT CAUSE (measured on this branch's base, PR #5347 / #5239):
//
//   The defect is a NAME collision, not an arity one. For a method call on an
//   `any`-typed receiver, `tryExternClassMethodOnAny` (calls-closures.ts) binds
//   the FIRST registered extern class declaring that method name — and it
//   returns BEFORE the compiled-class dispatcher in call-receiver-method.ts is
//   ever consulted. Its guard against hijacking a user method,
//   `sourceDefinesFunctionMember` (#3033), is scoped to ONE SOURCE FILE, so it
//   silently stops applying when the class and the call site live in different
//   modules — the ordinary provider/consumer shape.
//
//   So `class K { add(n) {…} }` in a provider, called as `inst.add(2)` from a
//   consumer, compiled to `env::Set_add(inst, 2)` (Set.prototype.add is the
//   first extern class declaring `add`) and answered `undefined`. And because
//   the extern arm short-circuits, the `__class_call_add_1` bridge export was
//   never even DEMANDED when that was the only `add` call site: a minimal probe
//   on base exported `__class_call_plusOne_1` for a sibling method of the SAME
//   arity on the SAME instance, and nothing at all for `add`.
//
// That is why the issue looked like "parametered methods don't dispatch":
// the members that failed (`add`, and the `get`/`set`/`has` collection family)
// all collide with a builtin, and every Temporal arithmetic member is in that
// set. The controls below pin the distinction — `subtract` and a 2-arg `two`
// answer correctly on base, `add` does not, on the identical instance.
//
// Base / after, single-module lane (probe run 2026-08-31):
//
//   staticAdd       "undefined"  → "A3"     ← Object.create(K.prototype)
//   dynamicAdd      "undefined"  → "A3"     ← Object.create(<value>.prototype)
//   newAdd          "A2" already            (typed receiver, never took the arm)
//   staticSubtract  "S-1" already           (no extern class declares it)
//   staticTwo       "T6" already            (2-arg control — NOT an arity bug)
//   staticHas       false        → "H3"    (Map/Set collision family)
//
// Linked lane, base: `add` answers correctly (the linker's consumer rewrite
// puts it on a different path) but `has` answers `false` — the `env::Set_has`
// binding. Both lanes answer the table above after the fix.
//
// A second, PRE-EXISTING defect surfaced while measuring this one and is fixed
// here because the fix above widens its reach: the class-method bridges boxed
// an `i32` result with `__box_number`, so a BOOLEAN-returning method answered
// `1`/`0` across the bridge (`String(inst.bigger(0))` → `"1"` on an `any`
// receiver, `"true"` on a typed one — measured on base, where `bigger` collides
// with nothing and so was never hijacked). Both bridges now honour the
// `boolean` marker the ValType already carries, which the closed dispatcher's
// ARGUMENT coercion honoured all along. Without it this PR would have turned
// `Temporal.PlainDate.from(…).equals(…)` from `true` into `1`.
//
// The `plainCollections` probe is the counter-control: a genuine Map/Set in the
// same program must keep working, since the fix DECLINES the extern binding for
// these names program-wide and lets the runtime-shape dispatch resolve them.

import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#5241 builtin-colliding class method names on an any-typed receiver", () => {
  itAnswersAsNode([
    [
      "the single-module lane calls the class method, not the extern builtin",
      {
        "/main.js": `import { K } from "./provider";

export function staticZero() { return K.makeStatic(1).zero(); }
export function staticAdd() { return K.makeStatic(1).add(2); }
export function staticHas() { return K.makeStatic(1).has(2); }
export function staticSubtract() { return K.makeStatic(1).subtract(2); }
export function staticTwo() { return K.makeStatic(1).two(2, 3); }
export function dynamicZero() { return K.makeDynamic(1).zero(); }
export function dynamicAdd() { return K.makeDynamic(1).add(2); }
export function dynamicHas() { return K.makeDynamic(1).has(2); }
export function dynamicTwo() { return K.makeDynamic(1).two(2, 3); }
export function staticEquals() { return String(K.makeStatic(1).equals(1)); }
export function staticBigger() { return String(K.makeStatic(1).bigger(0)); }
export function typedEquals() { const o = new K(); return String(o.equals(0)); }
export function newAdd() { const o = new K(); return o.add(2); }
export function typeofAdd() { return typeof K.makeStatic(1).add; }
export function plainCollections() {
  const s = new Set();
  s.add(7);
  const m = new Map();
  m.set("k", 9);
  return String(s.has(7)) + "/" + String(m.get("k")) + "/" + String(s.size);
}`,
        "/provider.js": `const slots = new WeakMap();
const registry = {};
function intrinsic(key) { return registry[key]; }

export class K {
  constructor() {}
  get v() { const s = slots.get(this); return s ? s.v : -1; }
  zero() { const s = slots.get(this); return "Z" + (s ? s.v : -1); }
  /** Collides with Set.prototype.add — the #5241 shape. */
  add(n) { const s = slots.get(this); return "A" + ((s ? s.v : 0) + n); }
  /** Collides with Map.prototype.get / .has / .set — the same family. */
  get_(n) { return n; }
  has(n) { const s = slots.get(this); return "H" + ((s ? s.v : 0) + n); }
  /** No extern class declares these: the control for "not an arity bug". */
  subtract(n) { const s = slots.get(this); return "S" + ((s ? s.v : 0) - n); }
  two(a, b) { const s = slots.get(this); return "T" + ((s ? s.v : 0) + a + b); }
  /** BOOLEAN returns: the bridge boxed these as numbers (see boolean probes). */
  equals(n) { const s = slots.get(this); return (s ? s.v : 0) === n; }
  bigger(n) { const s = slots.get(this); return (s ? s.v : 0) > n; }

  /** The hand-written spelling, lowered to \`struct.new\` before #5239. */
  static makeStatic(v) { const o = Object.create(K.prototype); slots.set(o, { v: v }); return o; }
  /** The minified-bundle spelling: the class arrives as a VALUE (#5239). */
  static makeDynamic(v) { const C = intrinsic("%K%"); const o = Object.create(C.prototype); slots.set(o, { v: v }); return o; }
}
registry["%K%"] = K;`,
      },
      {
        staticZero: [],
        staticAdd: [],
        staticHas: [],
        staticSubtract: [],
        staticTwo: [],
        dynamicZero: [],
        dynamicAdd: [],
        dynamicHas: [],
        dynamicTwo: [],
        staticEquals: [],
        staticBigger: [],
        typedEquals: [],
        newAdd: [],
        typeofAdd: [],
        plainCollections: [],
      },
    ],
  ]);
});
