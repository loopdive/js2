// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8602) A proxy of a function is callable wherever a built-in takes or calls a function, on the Prepared path, each
// against node. `n` counts the runs of the `apply` trap: a built-in that called the target directly would miss one.
import { afterEach, describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(yieldToRpc);

const SLOW = 300_000;
const PRELUDE = `
var log = [];
function note(name, make) { try { log.push(name + ":" + make()); } catch (e) { log.push(name + "!" + e.name); } }
var n = 0;
function P(f) { return new Proxy(f, { apply: function (t, self, args) { n++; return Reflect.apply(t, self, args); } }); }
function PP(f) { return new Proxy(P(f), {}); }
`;
const agrees = (body: string) =>
  agreesWithNode(`${PRELUDE}${body}\nvar out = log.join("\\n") + n;`, true, runnerOptions());

describe("#8602 a proxy of a function as a callback", { timeout: SLOW }, () => {
  it("runs its trap from every callback method", () =>
    agrees(`
// How often a sort asks its comparator is the engine's choice, so this trap does not count.
var down = new Proxy(function (a, b) { return b - a; }, { apply: function (t, self, args) { return t(args[0], args[1]); } });
var inc = P(function (x) { return x + 1; }), odd = PP(function (x) { return x % 2 === 1; }), seen = [];
note("Map.forEach", function () { new Map([[1, 2]]).forEach(P(function (v, k) { seen.push(v + k); })); return seen; });
note("Set.forEach", function () { new Set([4]).forEach(PP(function (v) { seen.push(v); })); return seen; });
note("map", function () { return [1, 2].map(inc); });
note("filter", function () { return [1, 2].filter(odd); });
note("forEach", function () { [1].forEach(P(function () { seen.push(this.k); }), { k: "t" }); return seen; });
note("some", function () { return [1, 2].some(odd) + "" + [1, 2].every(odd); });
note("find", function () { return [2, 3].find(odd) + "" + [2, 3].findIndex(odd); });
note("reduce", function () { return [1, 2, 3].reduce(P(function (a, b) { return a + b; })) + "" + [1, 2, 3].reduceRight(P(function (a, b) { return a + "" + b; })); });
note("sort", function () { return [1, 3, 2].sort(down); });
note("from", function () { return Array.from([1, 2], inc); });
note("ta", function () { return new Uint8Array([1, 2]).map(inc).join() + new Uint8Array([1, 2]).filter(odd).join(); });
note("ta sort", function () { return new Uint8Array([1, 3, 2]).sort(down).join(); });
note("ta from", function () { return Uint8Array.from([1], inc).join(); });
note("ab", function () { return typeof inc + inc(1) + inc.call(null, 2) + inc.apply(null, [3]) + inc.bind(null, 4)(); });
note("not", function () { return [1].map(new Proxy({}, {})); });
note("not2", function () { return new Map([[1, 1]]).forEach(new Proxy({}, {})); });
`));

  it("runs its trap from an iterator helper and a set method, and binds an async generator function", () =>
    agrees(`
var inc = P(function (x) { return x + 1; }), odd = PP(function (x) { return x % 2 === 1; });
note("reduce", function () { return [1, 2].values().reduce(P(function (a, b) { return a + b; })); });
note("some", function () { return [1, 2].values().some(odd) + "" + [1, 3].values().every(odd); });
note("find", function () { return [2, 3].values().find(odd); });
note("not", function () { return [1].values().some(new Proxy({}, {})); });
note("union", function () { return Array.from(new Set([1]).union({ size: 1, has: P(function () { return true; }), keys: P(function () { return [2].values(); }) })).join(); });
note("notkeys", function () { return new Set([1]).union({ size: 1, has: P(function () { return true; }), keys: new Proxy({}, {}) }); });
note("bindasync", function () { var g = async function* named(a, b) {}.bind(null, 1); return g.name + g.length; });
note("field", function () { class C { #f = inc; run(x) { return this.#f(x); } } return new C().run(1); });
`));

  it("is a conversion method, an accessor half, a reviver and an executor", () =>
    agrees(`
note("reviver", function () { return JSON.parse("[1,2]", P(function (k, v) { return typeof v === "number" ? v + 1 : v; })); });
note("toJSON", function () { return JSON.stringify({ toJSON: P(function () { return 7; }) }); });
note("replace", function () { return "abc".replace("b", P(function (m) { return m + m; })); });
note("executor", function () { var r = 0; new Promise(P(function (f) { r = typeof f; })); return r; });
note("then", function () { return Promise.resolve(1).then(P(function () {})) instanceof Promise; });
note("adder", function () { var m = 0, o = Map.prototype.set; Map.prototype.set = P(function (k, v) { m++; return o.call(this, k, v); }); try { new Map([[1, 2]]); } finally { Map.prototype.set = o; } return m; });
note("getter", function () { return Object.defineProperty({}, "a", { get: P(function () { return 5; }) }).a; });
note("valueOf", function () { return +{ valueOf: P(function () { return 5; }) }; });
note("toString", function () { return "" + { toString: P(function () { return "s"; }) }; });
note("iter", function () { var o = {}; o[Symbol.iterator] = P(function () { return [1, 2][Symbol.iterator](); }); return Array.from(o); });
note("next", function () { var o = {}, i = 0; o[Symbol.iterator] = function () { return { next: P(function () { return { done: i++ > 1, value: i }; }) }; }; var r = []; for (var x of o) r.push(x); return r; });
`));

  it("keeps receiver, arguments and errors in a direct call, call, apply and bind", () =>
    agrees(`
note("setter", function () { var o = { v: 1 }; Object.defineProperty(o, "a", { set: P(function (x) { this.v = x; }), get: new Proxy(function () { return this.v; }, {}) }); o.a = 7; return o.a + "" + n; });
note("bind", function () { function f(a, b) { return a + b; } var g = new Proxy(f, {}).bind(null, 1); return g(2) + g.name + g.length; });
note("bindtrap", function () { var seen = []; var g = new Proxy(function f(a, b) {}, { getOwnPropertyDescriptor: function (t, k) { seen.push("d" + k); return Reflect.getOwnPropertyDescriptor(t, k); }, get: function (t, k) { seen.push("g" + k); return k === "length" ? 9 : "nm"; } }).bind(null, 1); return seen.join() + g.name + g.length; });
note("call0", function () { return P(function () { "use strict"; return this === undefined ? arguments.length : "no"; }).call(); });
note("callp", function () { return P(function (a) { return this.k + a; }).call({ k: 1 }, 2); });
note("applybad", function () { return Reflect.apply(new Proxy({}, {}), null, 1); });
note("applylist", function () { return Reflect.apply(P(function () {}), null, 1); });
note("trapproxy", function () { return new Proxy({}, { get: P(function (t, k) { return k + "!"; }) }).x; });
note("args", function () { var got; var p = new Proxy(function () {}, { apply: function (t, s, a) { got = Array.isArray(a) + "" + a.length + (s === undefined); return got; } }); return p() + p(1, undefined); });
note("callcls", function () { return new Proxy(class {}, {})(); });
note("throws", function () { return [1].map(P(function () { throw new RangeError("x"); })); });
note("locale", function () { return [{ toLocaleString: P(function () { return "L"; }) }].toLocaleString(); });
note("join", function () { var a = [1]; a.join = P(function () { return "J"; }); return "" + a; });
`));

  it("constructs through its trap, and is refused or ignored where the target is not callable", () =>
    agrees(`
note("ctor", function () { function C(a) { this.a = a; this.n = arguments.length; } var p = new Proxy(new Proxy(C, {}), {}); var o = new p(3, 4), e = new p(); return o.a + "" + o.n + e.n + (o instanceof C); });
note("ctortrap", function () { var p = new Proxy(function () {}, { construct: function (t, a, nt) { return { l: a.length, s: nt === p }; } }); return new p().l + "" + new p(1, 2).l + new p().s + Reflect.construct(p, [1], Array).s; });
note("ctorbad", function () { return new (new Proxy(function () { return 1; }, { construct: function () { return 1; } }))(); });
note("ctornot", function () { return new (new Proxy({}, {}))(); });
note("thenbad", function () { return typeof Promise.resolve(1).then(new Proxy({}, {})); });
note("reviverbad", function () { return JSON.parse("[1]", new Proxy({}, {})); });
note("typeof", function () { return typeof P(function () {}) + typeof new Proxy({}, {}); });
note("notget", function () { return Object.defineProperty({}, "a", { get: new Proxy({}, {}) }); });
`));

  it("converts an array's new length", () =>
    agrees(`
function set(how, key) {
  var a = [1, 2, 3], v = {};
  v[key] = P(function () { return 1; });
  how(a, v);
  return a.length;
}
function assign(a, v) { a.length = v; }
function define(a, v) { Object.defineProperty(a, "length", { value: v }); }
note("valueOf", function () { return set(assign, "valueOf"); });
note("toPrimitive", function () { return set(assign, Symbol.toPrimitive); });
note("define", function () { return set(define, "valueOf"); });
note("skipped", function () {
  var a = [1, 2], v = {};
  v.valueOf = new Proxy({}, {});
  v.toString = P(function () { return "1"; });
  a.length = v;
  return a.length;
});
`));

  // §10.4.1.3 step 1: before the target's `length` and `name`.
  it("binds a function whose [[Prototype]] is a function, the target's answer first", () =>
    agrees(`
class A {} class Q extends A {}
note("derived", function () { return [Object.getPrototypeOf(Q.bind(null)) === A, Object.getPrototypeOf(A.bind()) === Function.prototype].join(); });
note("proxied", function () { return Object.getPrototypeOf(Function.prototype.bind.call(new Proxy(Q, {}), null)) === A; });
note("throws", function () { var h = { getPrototypeOf: function () { throw new RangeError(); }, get: function () { n++; } }; return typeof Function.prototype.bind.call(new Proxy(function () {}, h), null); });
note("generator", function () { return g.bind(null, 3)().next().value; });
function* g(a) { yield a; }
`));

  it("binds a function whose [[Prototype]] a trap answers as null or an object", () =>
    agrees(`
var answer = null, bound, h = { getPrototypeOf: function () { return answer; } };
function bind() { return Function.prototype.bind.call(new Proxy(function () {}, h), null); }
note("null", function () { return Object.getPrototypeOf(bind()); });
note("object", function () { answer = { inherited: 1 }; bound = bind(); return (Object.getPrototypeOf(bound) === answer) + "" + bound.inherited; });
`));

  it("is the right side of `instanceof`, whose `prototype` is read through its traps", () =>
    agrees(`
function A() {} function B() {}
var a = new A(), seen = [], plain = new Proxy(A, {});
var logs = new Proxy(A, { get: function (t, k) { seen.push(typeof k + (typeof k === "string" ? k : "")); return t[k]; } });
note("plain", function () { return (a instanceof plain) + "" + (new B() instanceof plain) + (1 instanceof plain); });
note("nested", function () { return a instanceof new Proxy(plain, {}); });
note("traps", function () { return (a instanceof logs) + seen.join(); });
note("other", function () { return a instanceof new Proxy(A, { get: function (t, k) { return k === "prototype" ? B.prototype : t[k]; } }); });
note("no prototype", function () { return a instanceof new Proxy(function () {}.bind(null), {}); });
note("bound proxy", function () { return a instanceof plain.bind(null); });
note("built-in", function () { return [] instanceof new Proxy(Array, {}); });
note("not callable", function () { return a instanceof new Proxy({}, {}); });
`));

  it("answers Function.prototype[@@hasInstance], as a method and through call", () =>
    agrees(`
function A() {}
var a = new A(), seen = [], own = Function.prototype[Symbol.hasInstance];
var logs = new Proxy(A, { get: function (t, k) { seen.push(typeof k + (typeof k === "string" ? k : "")); return t[k]; } });
note("operator", function () { return (a instanceof logs) + "" + ({} instanceof logs) + seen.splice(0).join(); });
note("method", function () { return logs[Symbol.hasInstance](a) + "" + logs[Symbol.hasInstance]({}) + seen.splice(0).join(); });
note("call", function () { return own.call(logs, a) + "" + own.call(logs, 1) + seen.splice(0).join(); });
note("not callable", function () { return own.call(new Proxy({}, {}), a); });
`));

  it("is asked for its prototype on the left side of `instanceof` (#9007)", () =>
    agrees(`function A() {}
note("of an instance", function () { return new Proxy(new A(), {}) instanceof A; });
note("of another object", function () { return new Proxy({}, {}) instanceof A; });`));

  it("is a grouping, flattening and searching callback, a comparator of a copy and a disposer", () =>
    agrees(`
var down = new Proxy(function (a, b) { return b - a; }, { apply: function (t, self, args) { return t(args[0], args[1]); } });
var odd = PP(function (x) { return x % 2 === 1; }), seen = [];
note("groupBy", function () { return Object.groupBy([1, 2, 3], odd).true; });
note("flatMap", function () { return [1, 2].flatMap(P(function (x) { return [x, x]; })); });
note("findLast", function () { return [3, 4].findLast(odd) + "" + [3, 4].findLastIndex(odd); });
note("toSorted", function () { return [1, 3, 2].toSorted(down); });
note("defer", function () { var s = new DisposableStack(); s.defer(P(function () { seen.push("d"); })); s.dispose(); return seen; });
note("adopt", function () { var s = new DisposableStack(); s.adopt(7, P(function (v) { seen.push(v); })); s.dispose(); return seen; });
note("use", function () { var s = new DisposableStack(); s.use({ [Symbol.dispose]: P(function () { seen.push("u"); }) }); s.dispose(); return seen; });
note("iterator helper", function () { [3, 4].values().forEach(P(function (x) { seen.push(x); })); return seen + "" + [3, 4].values().some(odd); });
note("set algebra", function () {
  var like = { size: 1, has: P(function (x) { return x === 2; }), keys: P(function () { return [2].values(); }) };
  return [...new Set([1, 2]).intersection(like)] + "" + [...new Set([1]).union(like)];
});
note("not callable", function () { new DisposableStack().defer(new Proxy({}, {})); });
`));

  // Not a TypeError, which a program could catch and take for an answer.
  it("ends at a named abort where a bound proxy is constructed", () =>
    abortsAtRunTime(
      `function C(a) { this.a = a; }
new (new Proxy(C, {}).bind(null, 1))();`,
      { ...runnerOptions(), deferTopLevelInit: true },
      "[[Construct]] of a bound proxy",
    ));

  it("is a promise reaction, a resolving `then` and a finally callback", () =>
    printsAsNode(`${PRELUDE}
Promise.resolve(1).then(P(function (v) { print("then " + v); throw 2; })).catch(P(function (e) { print("catch " + e); }))
  .finally(P(function () { print("finally " + arguments.length); })).then(function () { print("traps " + n); });
Promise.resolve({ then: P(function (resolve) { resolve(3); }) }).then(function (v) { print("thenable " + v); });
Promise.resolve(4).then(new Proxy({}, {})).then(function (v) { print("ignored " + v); });
`));
});
