// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9253) Object.defineProperties on a TypedArray, and the integrity levels of a view on a resizable buffer, against node.
import { afterEach, describe, it } from "vitest";
import { agreesWithNode, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterEach(yieldToRpc);

const PRELUDE = `
var out = "";
function note(name, fn) {
  try { out += name + "=" + String(fn()) + ";"; }
  catch (e) { out += name + "!" + e.name + ";"; }
}
function resizable(n) { return new ArrayBuffer(n, { maxByteLength: 8 }); }
`;
const agrees = (body: string) => agreesWithNode(PRELUDE + body, true, runnerOptions());

describe("#9253 properties and integrity of a TypedArray", { timeout: 300_000 }, () => {
  it("defines each element as Object.defineProperty does, and other keys as own properties", () =>
    agrees(`
note("elements", function () { var t = new Int8Array(3); return Object.defineProperties(t, { 0: { value: 7 }, 2: { value: "9" }, x: { value: "own" } }) === t && t.join() + t.x; });
note("full descriptor", function () { var t = new Uint8Array(1); Object.defineProperties(t, { 0: { value: 300, writable: true, enumerable: true, configurable: true } }); return t[0]; });
note("no value", function () { var t = new Uint8Array([5]); Object.defineProperties(t, { 0: { enumerable: true } }); return t[0]; });
note("past the end", function () { return Object.defineProperties(new Uint8Array(1), { 1: { value: 1 } }); });
note("not configurable", function () { return Object.defineProperties(new Uint8Array(1), { 0: { value: 1, configurable: false } }); });
note("accessor", function () { return Object.defineProperties(new Uint8Array(1), { 0: { get: function () { return 1; } } }); });
note("no descriptor", function () { return Object.defineProperties(new Uint8Array(1), { 0: 1 }); });
note("no map", function () { return Object.defineProperties(new Uint8Array(1), undefined); });
note("number as map", function () { return Object.defineProperties(new Uint8Array(1), 3).length; });
note("bigint", function () { var t = new BigInt64Array(1); Object.defineProperties(t, { 0: { value: 5n } }); return t[0]; });
note("function and class", function () { function f() {} class A {} Object.defineProperties(f, { a: { value: 3 }, 0: { value: 4 } }); Object.defineProperties(A, { s: { value: 1 } }); Object.defineProperties(A.prototype, { p: { value: 2 } }); return f.a + f[0] + A.s + new A().p; });
note("ordinary object", function () { return Object.defineProperties({}, { 0: { value: "o" } })[0]; });
`));

  it("reads every descriptor before the first define, and converts each value as it defines it", () =>
    agrees(`
var log = "", t = new Int16Array(2);
function value(name, n) { return { get value() { log += "read " + name + ","; return { valueOf: function () { log += "convert " + name + t.join() + ","; return n; } }; } }; }
note("order", function () { Object.defineProperties(t, { 1: value("b", 4), 0: value("a", 3) }); return log + t.join(); });
note("nothing defined", function () { t.fill(0); try { Object.defineProperties(t, { 0: { value: 1 }, 1: 2 }); } catch (e) { return e.name + t.join(); } });
note("first defined", function () { t.fill(0); try { Object.defineProperties(t, { 0: { value: 1 }, 5: { value: 2 } }); } catch (e) { return e.name + t.join(); } });
note("proxy of descriptors", function () { t.fill(0); Object.defineProperties(t, new Proxy({ 0: { value: 8 } }, {})); return t.join(); });
`));

  it("refuses an integrity level of a view on a resizable buffer, whatever its length", () =>
    agrees(`
["freeze", "seal", "preventExtensions"].forEach(function (name) {
  note(name + " tracking", function () { return Object[name](new Uint8Array(resizable(2))) ? 1 : 0; });
  note(name + " fixed window", function () { return Object[name](new Uint8Array(resizable(2), 0, 1)) ? 1 : 0; });
  note(name + " empty", function () { return Object[name](new Uint8Array(resizable(2), 0, 0)) ? 1 : 0; });
  note(name + " stays extensible", function () { var t = new Uint8Array(resizable(2)); try { Object[name](t); } catch (e) {} return Object.isExtensible(t); });
  note(name + " fixed buffer", function () { return Object[name](new Uint8Array(2)) ? 1 : 0; });
  note(name + " empty, fixed buffer", function () { return Object.isExtensible(Object[name](new Uint8Array(0))); });
  note(name + " proxy", function () { return Object.isExtensible(Object[name](new Proxy(function () {}, {}))); });
  note(name + " object", function () { return Object.isExtensible(Object[name]({ a: 1 })); });
  note(name + " function", function () { function f() {} return Object.isExtensible(Object[name](f)); });
  note(name + " class", function () { class A { static m() {} } return Object.isExtensible(Object[name](A)) + "" + Object.isSealed(A); });
  note(name + " primitive", function () { return Object[name](1); });
});
note("Reflect", function () { return [Reflect.preventExtensions(function () {}), Reflect.preventExtensions(new Uint8Array(resizable(1)))].join(); });
`));

  it("defines on a view of a resizable buffer as long as the element is in bounds", () =>
    agrees(`
var b = resizable(4), t = new Uint8Array(b, 1);
note("in bounds", function () { Object.defineProperties(t, { 2: { value: 6 } }); return new Uint8Array(b).join(); });
b.resize(2);
note("shrunk", function () { return Object.defineProperties(t, { 2: { value: 1 } }); });
note("resized by the conversion", function () { Object.defineProperties(t, { 0: { value: { valueOf: function () { b.resize(0); return 1; } } } }); return t.length; });
`));
});
