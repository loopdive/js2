// #2663 Slice 4 — `with` statement Tier 2: @@unscopables-aware HasBinding.
//
// Slices 1-3 gated every dynamic-`with` name resolution on the value-independent
// HasProperty (`__extern_has`), treating "present on the object" as HasBinding.
// That is incomplete: ECMA-262 §9.1.1.2.1 HasBinding for a `with` Object
// Environment Record filters a present property through the receiver's
// @@unscopables blocklist — a name whose `@@unscopables[name]` ToBoolean-coerces
// to true does NOT shadow the outer binding.
//
// Slice 4 routes the three HOST-mode with-gates (read / write / delete
// resolution) through the new `__with_has_binding` host helper, which applies
// the full predicate: HasProperty THEN the @@unscopables filter. Standalone is
// unchanged (the dynamic-`with` path is host-only — `__extern_has` is refused
// under --target standalone, #1472).
//
// NOTE: the test262 `binding-blocked-by-unscopables.js` mutates
// `env[Symbol.unscopables].x` across heterogeneous types (true → 'string' → 86 →
// {} → Symbol); the `{ x: true }` literal lowers to a typed struct whose numeric
// `x` field cannot hold those later values (the object-representation ceiling,
// #2580). The HasBinding LOGIC below is correct and isolated; flipping that
// specific corpus file additionally needs the dynamic any-typed representation.
import { describe } from "vitest";
import { itCompletesAsNode } from "./helpers/answers-as-node.js";

/** Each script throws when something is wrong. A module has no `with`. */
const SCRIPTS = {
  "a true-valued @@unscopables entry blocks the object binding (read falls to outer)": `function test() { var x = 0; var env = { x: 1 }; env[Symbol.unscopables] = { x: true }; var r; with (env) { r = x; } return r; }
if (test() !== 0) throw new Error(String(test()));`,
  "a truthy non-boolean @@unscopables entry (number) also blocks the binding": `function test() { var x = 0; var env = { x: 1 }; env[Symbol.unscopables] = { x: 86 }; var r; with (env) { r = x; } return r; }
if (test() !== 0) throw new Error(String(test()));`,
  "a false-valued @@unscopables entry does NOT block (object property wins)": `function test() { var x = 0; var env = { x: 1 }; env[Symbol.unscopables] = { x: false }; var r; with (env) { r = x; } return r; }
if (test() !== 1) throw new Error(String(test()));`,
  "an empty @@unscopables object does not block any name": `function test() { var x = 0; var env = { x: 1 }; env[Symbol.unscopables] = {}; var r; with (env) { r = x; } return r; }
if (test() !== 1) throw new Error(String(test()));`,
  "a non-object @@unscopables (string) is ignored — own property wins": `function test() { var marker = 0; var env = { y: 7 }; env[Symbol.unscopables] = ''; var r; with (env) { r = y; } return r; }
if (test() !== 7) throw new Error(String(test()));`,
  "@@unscopables only blocks the named property, not siblings": `function test() { var y = 0; var env = { x: 1, y: 2 }; env[Symbol.unscopables] = { x: true }; var r; with (env) { r = y; } return r; }
if (test() !== 2) throw new Error(String(test()));`,
  "@@unscopables is not consulted when the property is absent (getter not invoked)": `function test() { var x = 0; var env = {}; var cc = 0; Object.defineProperty(env, Symbol.unscopables, { get: function () { cc += 1; } }); with (env) { x; } return cc; }
if (test() !== 0) throw new Error(String(test()));`,
  "a blocked WRITE falls through to the outer binding": `function test() { var x = 0; var env = { x: 1 }; env[Symbol.unscopables] = { x: true }; with (env) { x = 9; } return x; }
if (test() !== 9) throw new Error(String(test()));`,
  "an unblocked WRITE still targets the object property (no regression)": `function test() { var env = { x: 1 }; with (env) { x = 9; } return env.x; }
if (test() !== 9) throw new Error(String(test()));`,
  "nested with: a blocked name on the inner object cascades to the outer with": `function test() { var a = { v: 1 }; var b = { v: 2 }; b[Symbol.unscopables] = { v: true }; var r; with (a) { with (b) { r = v; } } return r; }
if (test() !== 1) throw new Error(String(test()));`,
  "Slice 1 dynamic read (no @@unscopables) still works — no regression": `function test() { var o = { x: 42 }; var r; with (o) { r = x; } return r; }
if (test() !== 42) throw new Error(String(test()));`,
};

describe("#2663 Slice 4 — with @@unscopables HasBinding", () => {
  itCompletesAsNode(SCRIPTS);
});
