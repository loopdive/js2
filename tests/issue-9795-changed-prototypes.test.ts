// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9795 — An object with internal slots, a function or a built-in prototype gets a proxy or a function as its prototype;
// a `var` of a block is the property of the global object that a write through another name reaches.
import { afterAll, describe, expect, it } from "vitest";
import {
  abortsAtRunTime,
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
  runPrepared,
  yieldToRpc,
} from "./helpers/prepared-node-agreement.js";
import { PRELUDE } from "./helpers/two-realms.js";

afterAll(yieldToRpc);

const OUT = `
var out = "", log = [];
function t(f) { try { out += String(f()) + ";"; } catch (e) { out += e.constructor.name + ";"; } }
var handler = { get(target, key, receiver) {
  log.push(typeof key === "symbol" ? "symbol" : key);
  return Reflect.get(target, key, receiver);
} };
function link(o) { return Object.setPrototypeOf(o, new Proxy(Object.getPrototypeOf(o), handler)); }
`;
const agrees = (body: string) => agreesWithNode(`${OUT}${body}\nout += log;`, false, runnerOptions(), freshRealmOut);

/** Runs a program that throws where it finds something else than expected. */
const holds = async (body: string) => expect(await runPrepared(PRELUDE + body, runnerOptions())).toBe("returned");

describe("#9795 changed prototypes", { timeout: 300_000 }, () => {
  it("a collection below a proxy keeps its entries", () =>
    agrees(`
var s = link(new Set([1, 2]));
t(() => [Set.prototype.union.call(s, new Set([3])).size, log.length]);
t(() => [s.size, s.has(2), s instanceof Set, [...s], Array.from(s)]);
t(() => { s.add(9); s.x = 1; s.delete(1); return [s.size, Object.keys(s)]; });
t(() => { var it = s.values(); return [it.next().value, Object.prototype.toString.call(it)]; });
t(() => new Set([2]).union(s).size + new Set([2, 4]).intersection(s).size);
t(() => Object.prototype.toString.call(s));
var m = link(new Map([[1, 2], ["a", 3]]));
t(() => [m.get(1), m.size, m.has("b"), new Map(m).get("a"), m.delete(1), m.size]);
var key = {}, w = link(new WeakMap([[key, 5]]));
t(() => [w.get(key), w.delete(key), w.has(key)]);
class Sum extends Set { sum() { var n = 0; this.forEach((x) => (n += x)); return n; } }
t(() => link(new Sum([1, 2, 3])).sum());
class Heir extends Map {}
var heir = new Heir([[1, 2]]);
Object.setPrototypeOf(Heir.prototype, new Proxy(Map.prototype, handler));
t(() => [heir.get(1), Map.prototype.get.call(heir, 1), heir.size]);
function local(x) { var y = x; return Set.prototype.has.call(y, 2) && y.has(9); }
t(() => local(s));`));

  it("the iteration of such a collection, whose method the program does not name", () =>
    agrees(`
var s = link(new Set([1, 2])), m = link(new Map([[1, 2]]));
t(() => { var n = 0; for (var x of s) n += x; return [n, ...s, Array.from(s).length, new Set(s).size]; });
t(() => [new Map(m).get(1), [...m].join()]);`));

  it("no other value has the entries", () =>
    agrees(`
var s = link(new Set([1]));
t(() => Set.prototype.has.call(new Proxy(s, {}), 1));
t(() => Map.prototype.get.call(s, 1));
t(() => WeakSet.prototype.has.call(s, 1));
t(() => Set.prototype.has.call(Object.create(s), 1));
t(() => Object.create(s).size);
t(() => Set.prototype.has.call(link({}), 1));`));

  it("an arguments object below a proxy stays one", () =>
    agrees(`
function sloppy(x) { return link(arguments); }
function strict(x) { "use strict"; return link(arguments); }
var a = sloppy(1, 2), b = strict(3, 4);
t(() => [a.length, a[1], b[0], [...b], Array.prototype.join.call(a), Object.keys(a), JSON.stringify(b)]);
t(() => [a, b, Object.create(a), new Proxy(a, {}), link({}), link([])].map((x) => Object.prototype.toString.call(x)));
t(() => { a[1] = 9; a.length = 1; return [...a]; });
t(() => { delete a.length; return a.length; });
t(() => b.callee);
function mapped(p) { link(arguments); p = 5; var r = arguments[0]; arguments[0] = 7; return [r, p]; }
t(() => mapped(1));`));

  it("a function below a proxy", () =>
    agrees(`
var proxy = new Proxy({ z: 7, value: 3 }, handler);
var f = Object.setPrototypeOf(function named(q) { return 5; }, proxy);
t(() => [f(1), f.length, f.name, Object.getPrototypeOf(f) === proxy, f.z, "z" in f, f instanceof Function]);
t(() => Object.defineProperty({}, "x", f).x);
t(() => { delete f.length; delete f.name; var keys = []; for (var k in f) keys.push(k); return keys; });
t(() => { var o = Object.setPrototypeOf({}, f); return [o.z, "z" in o, o instanceof Object]; });
t(() => { f = Object.setPrototypeOf(f, Function.prototype); return f.call(null, 1); });`));

  // The realm reads a map of descriptors itself, and `value` would have to ask the proxy.
  it("a function below a proxy in a map of property descriptors stops", () =>
    abortsAtRunTime(
      `function f() {} Object.setPrototypeOf(f, new Proxy({ value: 3 }, {})); Object.defineProperties({}, { x: f });`,
      runnerOptions(),
    ));

  it("a function as the new prototype of an object", () =>
    agrees(`
function f() { return 3; } f.k = 4;
var o = {}; Object.setPrototypeOf(o, f);
t(() => [o.k, typeof o.call, o instanceof Function, o.name, Object.keys(o)]);
t(() => { var p = {}; p.__proto__ = f; return [typeof p, Object.getPrototypeOf(p).name]; });
t(() => { var p = { a: 1 }; Object.setPrototypeOf(p, class { static s() { return this.a; } }); return p.s(); });
t(() => { f.prototype.__proto__ = f; var i = new f(); return [i.k, typeof i.bind, i instanceof f]; });
t(() => { var g = function () {}, p = {}; Object.setPrototypeOf(g, p); return Object.setPrototypeOf(p, g); });
t(() => { var s = new Set([1]); Object.setPrototypeOf(s, f); return [typeof s.has, Set.prototype.has.call(s, 1)]; });`));

  it("a function as the prototype of Array.prototype", () =>
    agrees(`
Array.prototype.__proto__ = function base() { return 3; };
var a = [3, 1, 2];
t(() => [].__proto__());
t(() => [a.sort(), a.name, a.concat([5]).length, JSON.stringify(a), String(a), a.map((x) => x * 2), [...a, 7]]);
t(() => { var s = ""; for (var x of a) s += x; for (var k in a) s += k; var [p, q] = a; return s + p + q; });
t(() => [Array.isArray(a), Array.from(a).length, a.call === Function.prototype.call, a.hasOwnProperty(0)]);`));

  it("the methods of other objects with internal slots compile beside such a change", () =>
    holds(`
var bytes = new Uint8Array(3), o = {};
Object.setPrototypeOf(o, new Proxy({}, {}));
var read = bytes.setFromBase64("AQID").read;
if (read !== 4 || bytes.join() !== "1,2,3") throw bytes.join();
try { bytes.setFromBase64.call(o, "AQID"); } catch (e) { if (e instanceof TypeError) o = null; }
if (o) throw "accepted";`));

  it("a var of a block is the global object's property", () =>
    agrees(`
var o = this, write = function (v) { o.result = v; };
for (var i of [1, 2]) { var result = undefined; write(i); t(() => result); }
if (true) { var inner = 1; }
t(() => { o.inner = 4; return [inner, "inner" in o, Object.keys(o).includes("result")]; });`));

  it("another realm's function reaches such a var", () =>
    holds(`
var other = $262.createRealm().global;
other.home = this;
other.eval("function f() { home.result = this; }");
for (var maker of [Int8Array, Float64Array]) {
  var result = undefined;
  other[maker.name].from.call(maker, [1], other.f);
  if (result !== other) throw "another global object";
  if (!(other[maker.name].from([1, 2]) instanceof other[maker.name])) throw "another prototype";
}`));

  it("the global object refuses a proxy as its prototype, as a browser's does", () =>
    holds(`
var before = Object.getPrototypeOf(this), refused = false;
try { Object.setPrototypeOf(this, new Proxy({}, {})); } catch (e) { refused = e instanceof TypeError; }
if (!refused || Reflect.setPrototypeOf(this, new Proxy({}, {}))) throw "accepted";
if (Object.getPrototypeOf(this) !== before) throw "changed";`));
});
