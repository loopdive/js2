// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9082) A proxy whose target or handler is a proxy, a prototype chain through a proxy, and what a descriptor may
// change of a property that is not configurable.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const JOINED = `out = out.map(String).join("|");`;
const PROXIES = `
var out = [];
function row(n, f) { var v; try { v = String(f()); } catch (e) { v = "throws " + e.name; } out.push(n + ": " + v); }
var log = [];
function trace(name, target) {
  return new Proxy(target, new Proxy({}, { get: function (t, trap) { log.push(name + "." + trap); return undefined; } }));
}
function logged(f) { log = []; var v; try { v = String(f()); } catch (e) { v = "throws " + e.name; } return v + " [" + log.join(",") + "]"; }
row("handler proxy get", function () { return logged(function () { return trace("a", { x: 1 }).x; }); });
row("handler proxy keys", function () { return logged(function () { return Object.keys(trace("a", { x: 1, y: 2 })); }); });
row("entries", function () { return logged(function () { return Object.entries(trace("a", { x: 1, y: 2 })); }); });
row("descs", function () { return logged(function () { return Object.keys(Object.getOwnPropertyDescriptors(trace("a", { x: 1 }))); }); });
row("isFrozen", function () { return logged(function () { return Object.isFrozen(trace("a", Object.freeze({ x: 1, y: 2 }))); }); });
row("isFrozen no", function () { var o = { x: 1, y: 2 }; Object.preventExtensions(o); return logged(function () { return Object.isFrozen(trace("a", o)); }); });
row("isSealed", function () { return logged(function () { return Object.isSealed(trace("a", Object.seal({ x: 1, y: 2 }))); }); });
row("target proxy has", function () {
  return logged(function () { return "x" in new Proxy(trace("t", { x: 1 }), { has: function () { return false; } }); });
});
row("target proxy get", function () {
  return logged(function () { return new Proxy(trace("t", { x: 1 }), { get: function () { return 5; } }).x; });
});
row("target proxy set", function () {
  return logged(function () { return Reflect.set(new Proxy(trace("t", { x: 1 }), { set: function () { return true; } }), "x", 2); });
});
row("target proxy delete", function () {
  return logged(function () { return Reflect.deleteProperty(new Proxy(trace("t", { x: 1 }), { deleteProperty: function () { return true; } }), "x"); });
});
row("target proxy keys", function () {
  return logged(function () { return Reflect.ownKeys(new Proxy(trace("t", { x: 1 }), { ownKeys: function () { return ["x", "z"]; } })); });
});
row("target proxy keys locked", function () {
  return logged(function () { return Reflect.ownKeys(new Proxy(trace("t", Object.preventExtensions({ x: 1 })), { ownKeys: function () { return ["x", "z"]; } })); });
});
row("target proxy keys missing", function () {
  return logged(function () { return Reflect.ownKeys(new Proxy(trace("t", Object.freeze({ x: 1, y: 1 })), { ownKeys: function () { return ["y"]; } })); });
});
row("target proxy keys twice", function () {
  return logged(function () { return Reflect.ownKeys(new Proxy(trace("t", {}), { ownKeys: function () { return ["y", "y"]; } })); });
});
row("target proxy desc", function () {
  return logged(function () { return Object.getOwnPropertyDescriptor(new Proxy(trace("t", {}), { getOwnPropertyDescriptor: function () { return { value: 3, configurable: true }; } }), "q").value; });
});
row("target proxy define", function () {
  return logged(function () { return Reflect.defineProperty(new Proxy(trace("t", {}), { defineProperty: function () { return true; } }), "q", { value: 3 }); });
});
row("target proxy define ok", function () {
  return logged(function () { return Reflect.defineProperty(new Proxy(trace("t", {}), { defineProperty: function () { return true; } }), "q", { value: 3, configurable: true }); });
});
row("target proxy proto", function () {
  return logged(function () { return Object.getPrototypeOf(new Proxy(trace("t", Object.preventExtensions({})), { getPrototypeOf: function () { return Object.prototype; } })) === Object.prototype; });
});
row("target proxy setproto", function () {
  return logged(function () { return Reflect.setPrototypeOf(new Proxy(trace("t", Object.preventExtensions({})), { setPrototypeOf: function () { return true; } }), null); });
});
row("target proxy ext", function () {
  return logged(function () { return Object.isExtensible(new Proxy(trace("t", {}), { isExtensible: function () { return false; } })); });
});
row("target proxy prevent", function () {
  return logged(function () { return Reflect.preventExtensions(new Proxy(trace("t", {}), { preventExtensions: function () { return true; } })); });
});
function C() {}
row("instanceof", function () { return logged(function () { return trace("i", new C()) instanceof C; }); });
row("instanceof trap", function () { return new Proxy({}, { getPrototypeOf: function () { return C.prototype; } }) instanceof C; });
row("instanceof trap no", function () { return new Proxy({}, { getPrototypeOf: function () { return null; } }) instanceof C; });
row("instanceof trap throws", function () { return new Proxy({}, { getPrototypeOf: function () { throw new RangeError(); } }) instanceof C; });
row("instanceof fn proxy", function () { return new Proxy(function () {}, {}) instanceof Function; });
row("instanceof through chain", function () { return Object.create(new Proxy(new C(), {})) instanceof C; });
var arr = [];
row("isPrototypeOf", function () { return arr.isPrototypeOf(new Proxy({}, { getPrototypeOf: function () { return arr; } })); });
row("isPrototypeOf up", function () { return Object.prototype.isPrototypeOf(new Proxy({}, { getPrototypeOf: function () { return arr; } })); });
row("isPrototypeOf proxy this", function () { var p = new Proxy({}, {}); return [p.isPrototypeOf(Object.create(p)), p.isPrototypeOf({}), p.isPrototypeOf(1)]; });
row("hasOwnProperty", function () { return logged(function () { var p = trace("h", { x: 1 }); return [Object.prototype.hasOwnProperty.call(p, "x"), Object.prototype.hasOwnProperty.call(p, "y"), Object.hasOwn(p, "x"), Object.prototype.propertyIsEnumerable.call(p, "x")]; }); });
row("p.hasOwnProperty", function () { return new Proxy({ a: 1 }, {}).hasOwnProperty("a"); });
row("defineProperties", function () {
  return logged(function () { var o = {}; Object.defineProperties(o, trace("d", { x: { value: 1, enumerable: true }, y: { get: function () { return 8; } } })); return [o.x, o.y, Object.keys(o)]; });
});
row("create", function () { var o = Object.create(null, new Proxy({ x: { value: 4 } }, {})); return o.x; });
row("defineProperties bad", function () { return Object.defineProperties({}, new Proxy({ x: 4 }, {})); });
`;
const DEFINES = `
var out = [];
function row(n, f) { var v; try { v = String(f()); } catch (e) { v = "throws " + e.name; } out.push(n + ": " + v); }
var d = Reflect.defineProperty;
row("frozen", function () { var o = Object.freeze({ a: 1 }); return [d(o, "a", { value: 2 }), d(o, "a", { value: 1 }), d(o, "a", {}), d(o, "a", { writable: true }), d(o, "a", { writable: false }), d(o, "a", { enumerable: false }), d(o, "a", { enumerable: 1 }), d(o, "a", { configurable: true }), d(o, "a", { get: undefined }), d(o, "b", {}), o.a]; });
row("sealed", function () { var o = Object.seal({ a: 1 }); return [d(o, "a", { value: 2 }), o.a, d(o, "a", { get: function () {} }), d(o, "a", { value: 3, writable: false }), o.a, d(o, "a", { value: 4 }), o.a]; });
row("accessor", function () { var g = function () { return 5; }; var o = {}; Object.defineProperty(o, "x", { get: g }); return [d(o, "x", { get: g }), d(o, "x", { set: undefined }), d(o, "x", { set: g }), d(o, "x", { get: function () {} }), d(o, "x", { value: 5 }), d(o, "x", { writable: false }), o.x]; });
row("nan", function () { var o = Object.freeze({ a: NaN, z: 0 }); return [d(o, "a", { value: NaN }), d(o, "z", { value: -0 })]; });
row("array", function () { var a = Object.freeze([1, 2]); return [d(a, 0, { value: 1 }), d(a, 0, { value: 3 }), d(a, 5, { value: 3 }), d(a, "length", { value: 2 }), d(a, "length", { value: 1 })]; });
row("array grows", function () { var a = [1]; return [d(a, 3, { value: 9 }), a.length, d(a, "q", { value: 1 }), d(a, "length", { value: 1 }), a.length]; });
row("array fixed present", function () { var a = [1, 2]; Object.defineProperty(a, "length", { writable: false }); return [d(a, 1, { value: 7 }), a[1]]; });
row("regexp", function () { var r = /a/g; return [d(r, "lastIndex", { writable: false }), d(r, "lastIndex", { value: 3 }), Reflect.set(new Proxy(new Proxy(/x/g, {}), {}), "global", true)]; });
`;

it.each([
  ["the traps a proxy's target and handler run, in order", PROXIES],
  ["Reflect.defineProperty answers false where the property keeps its attributes", DEFINES],
])("%s", (_, program) => agreesWithNode(program + JOINED, true, runnerOptions()), 600_000);
