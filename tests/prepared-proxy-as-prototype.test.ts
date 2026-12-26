// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8596) `Object.create(proxy)`: the object's own properties come first, then the proxy's traps with the object as the
// receiver.
import { it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const TRACED = `var out = "", log = [];
function add(name, v) { out += name + "=" + v + " " + log.join() + "\\n"; log = []; }
var child;
var proxy = new Proxy({ a: 1, get self() { return this === child; } }, {
  get: function (t, k, r) { log.push("g:" + String(k) + (r === child)); return Reflect.get(t, k, r); },
  has: function (t, k) { log.push("h:" + String(k)); return k === "trapped" || k in t; },
  set: function (t, k, v, r) { log.push("s:" + String(k) + (r === child)); return k !== "refused" && Reflect.set(t, k, v, r); },
  getPrototypeOf: function (t) { log.push("p"); return null; }
});
child = Object.create(proxy, { own: { value: 5, writable: false, enumerable: true, configurable: true } });
`;

it.each([
  [
    "reads, presence tests and the prototype",
    `add("own", child.own);
add("inherited", child.a);
add("getter", child.self);
add("absent", child.nothing);
add("computed", child["a" + ""] + child[1]);
add("in", ["own" in child, "a" in child, "trapped" in child, "nothing" in child]);
add("Reflect", [Reflect.has(child, "a"), Reflect.get(child, "a"), Reflect.get(child, "self", 1)]);
add("prototype", [Object.getPrototypeOf(child) === proxy, Reflect.getPrototypeOf(child) === proxy]);
add("identity", [typeof child, child === child, child == proxy, Array.isArray(child)]);`,
  ],
  [
    "writes, definitions and deletes",
    `child.b = 2;
add("write", [child.b, Object.getOwnPropertyDescriptor(child, "b").enumerable]);
child.b = 3;
add("write own", child.b);
child.own = 6;
add("write read-only", child.own);
child.refused = 1;
add("refused", child.refused);
add("Reflect.set", [Reflect.set(child, "own", 1), Reflect.set(child, "c", 1), Reflect.set(child, "refused", 1), child.c]);
Object.defineProperty(child, "d", { get: function () { return this === child; }, configurable: true });
add("define", child.d);
add("delete", [delete child.d, delete child.a, child.d, child.a]);
(function () { "use strict"; try { child.own = 1; } catch (e) { add("strict", e instanceof TypeError); } })();`,
  ],
  [
    "a grandchild, a proxy of the object, and a prototype without traps",
    `var grand = Object.create(child); grand.x = 1;
add("grandchild", [grand.x, grand.own, grand.a, "a" in grand, Object.getPrototypeOf(grand) === child]);
var outer = new Proxy(child, {});
add("proxy of it", [outer.own, outer.a, "a" in outer, Object.getPrototypeOf(outer) === proxy]);
outer.y = 1;
add("write through", [child.y]);
var plain = Object.create(new Proxy([1, 2], {}));
add("array", [plain.length, plain[1], 1 in plain, plain[7]]);
plain[1] = "own";
add("array write", [plain[1], Object.getPrototypeOf(plain)[1], Array.prototype.join.call(plain, "-")]);`,
  ],
  [
    "Object.assign to and from the object",
    `var from = { b: 2, a: 3 };
add("target", [Object.assign(child, from) === child, child.b, child.a, Object.keys(child)]);
function thrown(run) { try { run(); return "none"; } catch (e) { return e instanceof TypeError; } }
add("refused", [thrown(function () { Object.assign(child, { c: 1, refused: 2, d: 3 }); }), Object.keys(child)]);
add("read-only", [thrown(function () { Object.assign(child, { own: 1 }); }), child.own]);
Object.defineProperty(child, "hidden", { value: 1, enumerable: false });
var to = {};
add("source", [Object.assign(to, child) === to, Object.keys(to), to.own + to.b]);
var spread = { x: 0, ...child };
add("spread", Object.keys(spread));`,
  ],
  [
    "setPrototypeOf that changes nothing",
    `add("same", [Object.setPrototypeOf(child, proxy) === child, Reflect.setPrototypeOf(child, proxy)]);
Object.preventExtensions(child);
add("locked", [Reflect.setPrototypeOf(child, {}), Reflect.setPrototypeOf(child, null), Reflect.setPrototypeOf(child, proxy)]);
try { Object.setPrototypeOf(child, {}); } catch (e) { add("throws", e instanceof TypeError); }
add("prototype", [Object.getPrototypeOf(child) === proxy, child.a, Object.keys(child)]);`,
  ],
  [
    "private elements installed on the object, on the proxy and on a proxy of the object",
    `class B { constructor(o) { return o; } }
class C extends B {
  #x = 1;
  #m(a) { return a + this.#x; }
  get #g() { return this.#x; }
  set #g(v) { this.#x = v; }
  static has(o) { return #x in o; }
  static use(o) { o.#g = o.#x + 1; return [o.#g, o.#m(10)]; }
}
var use = function (o) { try { return C.use(o); } catch (e) { return e instanceof TypeError; } };
var twice = function (o) { try { new C(o); return "none"; } catch (e) { return e instanceof TypeError; } };
[["object", child], ["proxy", proxy], ["proxy of it", new Proxy(child, {})]].forEach(function (row) {
  add(row[0], [C.has(row[1]), use(row[1]), new C(row[1]) === row[1], C.has(row[1]), use(row[1]), twice(row[1])]);
});
add("own lists", [use(child), use(proxy), C.has(Object.create(proxy)), C.has(Object.create(child)), Object.keys(child)]);`,
  ],
  [
    "an object whose prototype is revoked, which is not revoked itself",
    `var r = Proxy.revocable({ a: 1 }, {});
var c = Object.create(r.proxy, { own: { value: 1, writable: true, enumerable: true, configurable: true } });
r.revoke();
function attempt(name, run) { try { add(name, run()); } catch (e) { add(name, e instanceof TypeError); } }
attempt("own", function () { return c.own; });
attempt("own write", function () { c.own = 2; return c.own; });
attempt("keys", function () { return Object.keys(c); });
attempt("inherited", function () { return c.a; });
attempt("in", function () { return ["own" in c, "a" in c]; });
attempt("new write", function () { c.b = 1; return "stored"; });
attempt("prototype", function () { return [Object.getPrototypeOf(c) === r.proxy, Object.setPrototypeOf(c, r.proxy) === c]; });
attempt("proxy of it", function () { return new Proxy(c, {}).own; });
attempt("read through a proxy of it", function () { return new Proxy(c, {}).a; });
attempt("delete", function () { return [delete c.own, Object.keys(c).length]; });
attempt("deleted", function () { return c.own; });`,
  ],
] as const)("%s agree with node", (_label, body) => agreesWithNode(TRACED + body, true, runnerOptions()), 900_000);

// (#8602) A proxy is callable where its target is; an object that inherits from one never is.
it("is no function where its prototype is a callable proxy", async () => {
  await agreesWithNode(
    `
var callable = new Proxy(function () { return 7; }, {});
var child = Object.create(callable);
function failure(run) { try { run(); return "none"; } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }
var out = [
  callable(),
  typeof child,
  failure(function () { child(); }),
  failure(function () { [1].map(child); }),
  failure(function () { new child(); }),
  failure(function () { Object.defineProperty({}, "x", { get: child }); }),
  failure(function () { Reflect.construct(child, []); }),
  failure(function () { Reflect.construct(callable, [], child); }),
  failure(function () { new (new Proxy(child, {}))(); }),
  failure(function () { Reflect.apply(child, null, []); }),
  failure(function () { Function.prototype.bind.call(child, null); }),
  failure(function () { Function.prototype.toString.call(child); }),
].join();`,
    true,
    runnerOptions(),
  );
}, 180000);

// (#8211) The realm cannot store another prototype for such an object: no change is made in silence.
it("stops by name where its prototype would change", async () => {
  await abortsAtRunTime(
    "Object.setPrototypeOf(Object.create(new Proxy({}, {})), {});",
    runnerOptions(),
    "a prototype change of or to an object that is no ordinary one",
  );
}, 180000);

// (#8674) A promise takes it for the ordinary object it is, whatever its prototype proxies.
it("resolves a promise as an ordinary object", async () => {
  await printsAsNode(`
var child = Object.create(new Proxy({ a: 1 }, {}));
Promise.resolve(child).then(function (v) { print("resolve " + (v === child)); });
new Promise(function (f) { f(child); }).then(function (v) { print("resolving function " + (v === child)); });
(async () => { var v = await child; print("await " + (v === child)); })();
var thenable = Object.create(new Proxy({ then: function (f) { print("then " + (this === thenable)); f(7); } }, {}));
Promise.resolve(thenable).then(function (v) { print("thenable " + v); });
var heir = Object.create(new Proxy(Promise.resolve(1), {}));
Promise.resolve(heir).then(null, function (e) { print("no promise " + (e instanceof TypeError)); });
Promise.resolve(5).then(Object.create(new Proxy(function () {}, {}))).then(function (v) { print("no callback " + v); });`);
}, 180000);

it("becomes a string as an ordinary object does", async () => {
  await printsAsNode(`
print(String(Object.create(new Proxy({}, {}))));
print(String(Object.create(new Proxy({ toString: function () { return "own " + this.a; }, a: 1 }, {}))));
function local() { var child = Object.create(new Proxy({}, { get: function (t, k) { return k === Symbol.toStringTag ? "Tag" : t[k]; } })); return "" + child; }
print(local());`);
}, 180000);
