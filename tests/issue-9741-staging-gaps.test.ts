// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9741 — General gaps that the staging tests of test262 showed: each program ended at a run-time abort, was refused or
// answered something else, and agrees with node now.
import { afterAll, describe, expect, it } from "vitest";
import {
  agreesWithNode,
  freshRealmOut,
  runnerOptions,
  runPrepared,
  yieldToRpc,
} from "./helpers/prepared-node-agreement.js";
import { agreesInTwoRealms, OTHER, stopOf } from "./helpers/two-realms.js";

afterAll(yieldToRpc);

const OUT = `
var out = "";
function t(f) { try { out += String(f()) + ";"; } catch (e) { out += e.constructor.name + ";"; } }
`;
const agrees = (body: string) => agreesWithNode(OUT + body, true, runnerOptions(), freshRealmOut);

describe("#9741 general gaps of the staging tests", { timeout: 300_000 }, () => {
  it("a literal's __proto__ may be a function or a proxy, and names no function", () =>
    agrees(`
var fn = function (a, b) {}; fn.q = 5;
var o = { x: 1, __proto__: fn, get y() { return this.x + 1; }, ["z"]: 3 };
t(() => Object.getPrototypeOf(o) === fn); t(() => [o.q, o.y, o.z, o.length, o instanceof Function]);
t(() => Object.keys(o));
var p = new Proxy({ z: 9 }, { get(target, key) { return key === "z" ? target.z : "got " + String(key); } });
var u = { a: 1, __proto__: p, b: 2 };
t(() => [u.a, u.b, u.z, u.w, Object.getPrototypeOf(u) === p]);
t(() => ({ k() { return super.q; }, __proto__: { q: 3 } }).k());
function make(v) { return { b: 2, __proto__: v, c: 3 }; }
t(() => [make(4).c, make(null).b, make([1, 2])[1], Object.getPrototypeOf(make(null))]);
t(() => JSON.stringify(Object.getPrototypeOf({ __proto__: function () {} }).name));
t(() => JSON.stringify(Object.getPrototypeOf({ "__proto__": class {} }).name));
t(() => ({ ["__proto__"]: function () {} }).__proto__.name);`));

  it("such a literal is known as what it is where it is used in place", () =>
    agrees(`
var fn = function (a, b) {}; fn.q = 5;
var proxy = new Proxy({ z: 9 }, {});
t(() => { var o = { x: 3, __proto__: { y: 2, __proto__: fn } }; return o.x + o.y + o.q; });
t(() => { var o = { x: 3, __proto__: { y: 2, __proto__: proxy } }; return o.x + o.y + o.z; });
t(() => { var o = [{ x: 3, __proto__: { y: 2, __proto__: fn } }][0]; return [o.y, o.q, "y" in o]; });
t(() => { var o = { a: 1, __proto__: fn, b: 2 }, s = ""; for (var k in o) s += k; o.a++; return [s, o.a, delete o.b, Object.keys(o)]; });
t(() => [({ x: 1, __proto__: fn }).q, Object.isFrozen({ x: 1, __proto__: proxy }), { __proto__: fn } instanceof Function]);
t(() => { var o = Object.freeze({ a: 1, __proto__: fn }); return [Object.isFrozen(o), Object.getOwnPropertyNames(o)]; });
t(() => "s" + { toString() { return "t" + this.q; }, __proto__: fn });
t(() => { var { q, x } = { x: 1, __proto__: fn }; return [q, x]; });`));

  it("a parameter's default names its anonymous function", () =>
    agrees(`
function f(a = function () {}, b = () => 1, c = class {}, { d = function* () {} } = {}, e = (function () {}, function () {})) {
  return [a.name, b.name, c.name, d.name, e.name];
}
t(() => f()); t(() => ((g = function () {}) => g.name)()); t(() => f(function own() {})[0]);`));

  it("a built-in's text has the name it was made with", () =>
    agrees(`
Object.defineProperty(Math.asin, "name", { value: "changed" });
[Array, Object.prototype.toString, decodeURI, Math.asin, RegExp.prototype[Symbol.split],
  Object.getOwnPropertyDescriptor(RegExp.prototype, "flags").get, Function.prototype, function () {}.bind(),
  new Proxy(Array, {}), Object.getOwnPropertyDescriptor(Object.prototype, "__proto__").set,
].forEach((f) => t(() => Function.prototype.toString.call(f)));
t(() => Map); t(() => "" + [].map);`));

  // V8 writes `function get $&()`, which is no NativeFunction.
  it("but a name that a NativeFunction cannot spell", async () =>
    expect(
      await runPrepared(
        `var text = (key) => String(Object.getOwnPropertyDescriptor(RegExp, key).get);
if (text("$1") !== "function get $1() { [native code] }") throw 1;
for (var key of ["$&", "$+", "$\`", "$'"]) if (text(key) !== "function () { [native code] }") throw 2;`,
        runnerOptions(),
      ),
    ).toBe("returned"));

  it("lists the keys of objects whose prototype chain is the realm's, and asks a built-in whether it is frozen", () =>
    agrees(`
function keys(o) { return Reflect.ownKeys(o).map(String); }
t(() => keys({ b: 1, a: 2, 1: 3, [Symbol("s")]: 4 })); t(() => keys([1, 2])); t(() => keys(new Proxy({ q: 1 }, {})));
t(() => Object.getOwnPropertyNames({ __proto__: { x: 1 }, y: 2 }));
t(() => [Object.isFrozen(Array.prototype), Object.isSealed(Object.prototype), Object.isFrozen(Object.freeze([1]))]);
var listed = Object.getOwnPropertyNames(Object.prototype);
t(() => ["__proto__", "constructor", "hasOwnProperty", "toString"].every((name) => listed.includes(name)));
t(() => delete globalThis.Reflect); t(() => typeof Reflect);`));

  it("for-in walks what a primitive's object has", () =>
    agrees(`
var seen = "";
t(() => { for (var k in 5) seen += k; for (var k in true) seen += k; for (var k in "ab") seen += k; return seen; });
Number.prototype.extra = 1;
t(() => { for (var k in 5) seen += k; return seen; });
delete Number.prototype.extra;
with ({ v: 7, w: "cd", o: { x: 1 } }) {
  for (var k in v) seen += k;
  for (var k in w) seen += k;
  for (var k in o) seen += k;
}
t(() => seen);`));

  it("a Script's class may have the name of a type of TypeScript's library", () =>
    agrees(`
class PropertyKey { constructor(k) { this.k = k; } toString() { return this.k; } }
class Record { get size() { return 2; } }
function Partial() { return "p"; }
var o = { a: null }; o[new PropertyKey("a")] ??= 4;
t(() => o.a); t(() => new Record().size); t(() => Partial()); t(() => PropertyKey.name + Record.name);`));

  it("Reflect.construct makes a Function of a text and a RegExp, by the prototype of its newTarget", () =>
    agrees(`
function Mine() {}
var f = Reflect.construct(Function, ["a", "return a + 1"], Mine);
t(() => [f(2), Object.getPrototypeOf(f) === Mine.prototype, Function.prototype.toString.call(f)]);
t(() => Reflect.construct(Function, ["a b", ""], Mine));
[RegExp].forEach((C) => {
  var r = Reflect.construct(C, ["a+", "g"], Mine);
  t(() => [typeof Symbol, Object.getPrototypeOf(r) === Mine.prototype, RegExp.prototype.exec.call(r, "baa")[0]]);
});`));

  it("arrays and built-ins of a second realm", () =>
    agreesInTwoRealms(`
out = [other.Array.from([1, 2]) instanceof other.Array, other.Array.of.call(Array, 7) instanceof Array].join();
class List extends Array { static get [Symbol.species]() { return other.Array; } }
var mapped = new List(1, 2).map((x) => x * 2);
out += ";" + [mapped instanceof other.Array, mapped.join("/")].join();
out += ";" + Reflect.apply(other.Array.prototype.concat, [1], [2, [3]]).join();
out += ";" + (Object.getPrototypeOf(Reflect.construct(other.Date, [0], Array)) === Array.prototype);
other.eval("function twice(x) { return x * 2; }");
out += ";" + [other.twice(4), other.eval("twice(5)"), typeof twice].join();
var g = other.eval("var held = 3; (function () { return held; })");
other.held = 4;
out += ";" + g();
out += ";" + Object.getOwnPropertyNames(other.Object.prototype).sort();
out += ";" + other.Object.getOwnPropertyNames(Object.prototype).length;`));

  const RECURSIVE = `other.eval("function f(n) { return n < 2 ? 1 : n * f(n - 1); }"); var f = other.f;`;
  const READER = `var held = 1; other.held = 4; var read = other.eval("(function () { return held; })");`;
  for (const [title, body] of [
    ["may be replaced by a copied member", `${RECURSIVE} Object.assign(other, { f: String }); f(3);`],
    ["may be replaced by a computed key", `${RECURSIVE} var k = "f"; other[k] = String; f(3);`],
    ["may be deleted", `${READER} Reflect.deleteProperty(other, "held"); read();`],
    ["may be deleted by a computed key", `${READER} var k = "held"; delete other[k]; read();`],
  ] as const)
    it(`stops at a text for a second realm whose name ${title}`, async () =>
      expect(await stopOf(OTHER + body)).toContainEqual(expect.stringMatching(/^__js_value_unsupported/)));
});
