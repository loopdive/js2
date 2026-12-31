// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9045: a call whose function the facts know goes to a body with typed `this`, parameters and result. Each program
 * runs with such calls, without them, and in the JS engine; the three answers are the same.
 */
import { describe, expect, it } from "vitest";
import { binaryOf, checkCalls as check, run } from "./helpers/sealed-programs.js";

const POINT = `
function P(x, y) { this.x = x; this.y = y; this.next = null; }
P.prototype.add = function (o) { return new P(this.x + o.x, this.y + o.y); };
P.prototype.dot = function (o) { return this.x * o.x + this.y * o.y; };
P.prototype.move = function (dx) { this.x += dx; };
P.prototype.link = function (p) { this.next = p; return this; };
P.prototype.sum = function () { return this.next == null ? this.x : this.x + this.next.sum(); };
`;
const REPORT = `
var out = [];
function t(f) { try { out.push(String(f())); } catch (e) { out.push(e instanceof TypeError ? "TypeError" : "other " + e); } }
`;

describe("#9045 direct calls on instances of sealed constructors", { timeout: 120_000 }, () => {
  it("passes instances and numbers and gives them back", async () => {
    await check(
      `${POINT} function test() { var p = new P(3, 4), q = new P(1, 2), s = 0;
        q.link(p).move(5);
        for (var i = 0; i < 10; i++) { s += p.dot(q); q = q.add(p); }
        return [s, q.x, q.y, q.sum(), p.link(q).sum()].join(); }`,
      ["q.link", "q.link(p).move", "p.dot", "q.add", "q.sum", "p.link", "p.link(q).sum", "this.next.sum"],
    );
  });

  it("gives back what the facts prove where a comment names another type", async () => {
    await check(
      `function Tree() { this.root = null; this.size = 0; }
      /** @constructor */ Tree.Node = function (key) { this.key = key; this.right = null; };
      /** @param {number} key @return {Tree.Node} */
      Tree.prototype.add = function (key) { var n = new Tree.Node(key); n.right = this.root; this.root = n; this.size++; return n; };
      /** @return {Tree.Node} */
      Tree.prototype.find = function (key) {
        var current = this.root;
        while (current && current.key !== key) current = current.right;
        return current;
      };
      /** @return {string} */ Tree.prototype.count = function () { return this.size; };
      function test() { var t = new Tree(); t.add(1); t.add(2).key += 5;
        return [t.find(7).key, t.find(1).key, t.find(3), t.count() + 1].join(); }`,
      ["t.add", "t.count", "t.find"],
    );
  });

  it("throws the TypeError for null and undefined before the arguments run", async () => {
    await check(
      `${POINT}${REPORT} var log = ""; function n(v) { log += v; return v; }
      function H() { this.p = null; this.u = undefined; }
      function test() { var h = new H(), p = new P(1, 2);
        t(function () { return h.p.dot(n(1)); });
        t(function () { return h.u.dot(n(2)); });
        t(function () { h.p = p; h.u = p; return h.p.dot(p) + h.u.dot(p); });
        t(function () { return p.next.dot(p); });
        return out.join(" ") + log; }`,
      ["h.p.dot", "h.u.dot"],
    );
  });

  it("evaluates the receiver, the arguments and the call in order", async () => {
    await check(
      `${POINT} var log = "", one; function n(v) { log += v; return v; } function at(v) { log += v; return one; }
      function test() { one = new P(1, 1);
        at("a").move(n(2)); at("b").move(n(3), n(4)); at("c").move();
        return log + one.x; }`,
      ['at("a").move', 'at("b").move', 'at("c").move'],
    );
  });

  it("gives undefined for a missing argument", async () => {
    await check(
      `function A(v) { this.v = v; }
      A.prototype.set = function (a, b) { this.v = typeof a + typeof b + (b === undefined) + (b === null); return b; };
      function test() { var a = new A(""), r = a.set(1), s = a.v; a.set(1, 2, 3); a.v += s; a.set(); s += a.v;
        a.set(1, null); return s + a.v + r; }`,
      ["a.set"],
    );
  });

  it("does not call directly what can change", async () => {
    await check(
      `${POINT} function test() { var p = new P(1, 2), s = p.dot(p);
        P.prototype.dot = function (o) { return -1; }; return s + "," + p.dot(p) + "," + p.sum(); }`,
      ["p.sum"],
    );
    await check(
      `${POINT}${REPORT} function test() { var p = new P(1, 2); 
        t(function () { return p.late(1); });
        P.prototype.late = function (a) { return a + this.x; };
        t(function () { return p.late(1); });
        P.prototype.late = 5;
        t(function () { return p.late(1); });
        return out.join(" "); }`,
      [],
    );
  });

  it("answers a call by other means as well as a direct one", async () => {
    await check(
      `${POINT} function test() { var p = new P(1, 2), q = new P(3, 4), f = P.prototype.dot, b = P.prototype.dot.bind(p);
        return [p.dot(q), f.call(p, q), f.apply(q, [q]), b(q), P.prototype.dot.length, typeof f,
          p.dot === f, [q, p].map(P.prototype.dot, p).join("/")].join(); }`,
      ["f.call", "p.dot"],
    );
  });

  it("does not type what a primitive or the global object can reach as this", async () => {
    await check(
      `var g = 7;
      function A(v) { this.v = v; }
      A.prototype.get = function () { return typeof this + (this === undefined); };
      function test() { var a = new A(1), f = A.prototype.get; return a.get() + f() + f.call(3) + f.call("s"); }`,
      [],
    );
  });

  it("keeps null, undefined and the types of values apart", async () => {
    await check(
      `${POINT}${REPORT} P.prototype.pick = function (k) { if (k === 0) return null; if (k === 1) return this; };
      P.prototype.some = function (k) { if (k) return this; return undefined; };
      P.prototype.kind = function (v) { return typeof v; };
      P.prototype.same = function (a, b) { return a === b; };
      P.prototype.mixed = function (k) { return k ? 1 : "s"; };
      P.prototype.is = function (k) { return k > 1; };
      P.prototype.none = function () {};
      function test() { var p = new P(1, 2);
        for (var i = 0; i < 3; i++) { var v = p.pick(i);
          out.push(typeof v, v === null, v === undefined, v == null, v === p, v ? 1 : 0, !v, String(v === p.pick(i))); }
        out.push(p.some(1) === p, p.some(0) === undefined, p.some(0) === null, typeof p.some(0));
        out.push(p.kind(1), p.kind("a"), p.kind(p), p.kind(null), p.kind(), p.kind(true));
        out.push(p.same(p, p), p.same(p, null), p.same(null, undefined), p.same(NaN, NaN), p.same(0, -0));
        out.push(p.mixed(1) + 1, p.mixed(0) + 1, p.is(1), p.is(2) === true, typeof p.is(2), p.is(2) + 1);
        out.push(p.none(), typeof p.none(), p.none() === undefined, 1 / p.same.length);
        return out.join(" "); }`,
      ["p.pick", "p.some", "p.kind", "p.same", "p.mixed", "p.is", "p.none"],
    );
  });

  it("lets the body store in its parameters and locals", async () => {
    await check(
      `${POINT} P.prototype.last = function (p, n) { while (n > 0 && p.next !== null) { p = p.next; n = n - 1; } n = n + 0.5;
        var r = p; r = r.next; if (r === null) r = "end"; return n + typeof r; };
      P.prototype.retype = function (a) { var s = this.x; s = s + a; a = "t"; s = s + a; return s; };
      P.prototype.hoist = function (k) { if (k) { var u = this.x; } return typeof u; };
      function test() { var a = new P(1, 0), b = new P(2, 0), c = new P(3, 0); a.link(b); b.link(c);
        return [a.last(a, 9), a.last(a, 2), a.retype(4), a.hoist(0), a.hoist(1)].join(); }`,
      ["a.link", "b.link", "a.last", "a.retype", "a.hoist"],
    );
  });

  it("recurses, also through a strict tail call", async () => {
    await check(
      `"use strict"; function N(v) { this.v = v; }
      N.prototype.fib = function (n) { return n < 2 ? n : this.fib(n - 1) + this.fib(n - 2); };
      N.prototype.down = function (n) { if (n === 0) return this.v; return this.down(n - 1); };
      N.prototype.even = function (n) { return n === 0 ? true : this.odd(n - 1); };
      N.prototype.odd = function (n) { return n === 0 ? false : this.even(n - 1); };
      function test() { var n = new N(5); return [n.fib(12), n.down(1000), n.even(1001), n.odd(7)].join(); }`,
      ["this.fib", "this.down", "this.odd", "this.even", "n.fib", "n.down", "n.even", "n.odd"],
    );
  });

  it("lets exceptions through, with finally and catch in the body", async () => {
    await check(
      `${POINT}${REPORT} P.prototype.fail = function (k) { try { if (k) throw new TypeError("k"); return this.x; }
        finally { this.x += 10; } };
      P.prototype.guard = function (k) { try { return this.fail(k); } catch (e) { return -this.x; } };
      function test() { var p = new P(1, 2);
        t(function () { return p.fail(0); }); t(function () { return p.fail(1); });
        t(function () { return p.guard(1); }); t(function () { return p.guard(0); });
        return out.join(" ") + p.x; }`,
      ["p.fail", "p.guard", "this.fail"],
    );
  });

  it("picks the method by the receiver's constructor", async () => {
    await check(
      `function I(k) { this.k = k; } I.prototype.run = function (p) { return p; };
      I.prototype.name = function () { return "I" + this.k; }; I.prototype.next = function (v) { return v; };
      function J(k) { this.k = k; this.l = 1; }
      J.prototype.run = function (p) { this.l++; if (this.l > 3) return null; return p; };
      J.prototype.name = function () { return this.l; }; J.prototype.next = function (v) { return v + 1; };
      function K(k) { this.k = k; } K.prototype.run = function (p, q) { if (q) return p; };
      K.prototype.name = function () { return true; }; K.prototype.next = function () { return this.k; };
      function T(task) { this.task = task; }
      T.prototype.go = function (p, q) { return this.task.run(p, q); };
      T.prototype.name = function () { return this.task.name(); };
      T.prototype.next = function (v) { return this.task.next(v) + this.task.next(1); };
      function test() { var out = [], ts = [new T(new I(1)), new T(new J(2)), new T(new K(3))], v = new I(9);
        for (var r = 0; r < 4; r++) for (var i = 0; i < 3; i++) { var x = ts[i].go(v, r & 1);
          out.push(x === v, x === null, x === undefined, x ? x.k : "-", ts[i].name(), typeof ts[i].name(), ts[i].next(r)); }
        return out.join(" "); }`,
      ["this.task.run", "this.task.name", "this.task.next", "ts[i].go", "ts[i].name", "ts[i].next"],
    );
    await check(
      `function I() {} I.prototype.run = function () { return 1; }; function J() {} if (this.none) J.prototype.run = I;
      function test() { var s = "", all = [new I(), new J()];
        for (var i = 0; i < 2; i++) try { s += all[i].run(); } catch (e) { s += e instanceof TypeError; } return s; }`,
      ["all[i].run"],
    );
  });

  it("converts what a typed field or a call gives as the language says", async () => {
    await check(
      `function P(x) { this.b = x > 1; this.s = "3"; this.n = x; this.o = this; this.u = undefined; }
      P.prototype.is = function () { return this.b; }; P.prototype.str = function () { return this.s; };
      P.prototype.num = function () { return this.n; };
      function test() { var p = new P(3), s = 0, n = 5, k = p; s += p.is(); s += p.num(); n += p.num() / 2; n -= p.is(); k = k.o;
        return [p.is() + 1, p.b + p.b, p.is() * 2, -p.is(), p.is() == 1, p.is() === 1, p.is() + "s", p.str() * 2, p.str() + 1,
          p.str() == 3, p.num() + "a", p.num() == "3", p.num() + p.str(), p.num() && p.str(), !p.num(), p.num() | 0,
          p.num() & p.is(), p.n << 2, s, n, k === p, k == null, k ? 1 : 2, !k, k && k.n, typeof (k ?? 1)].join(); }`,
      ["p.is", "p.num", "p.str"],
    );
  });

  it("leaves getters, arguments and eval-like uses to the generic call", async () => {
    await check(
      `${POINT} P.prototype.count = function () { return arguments.length; };
      P.prototype.dflt = function (a, b) { return (function () { return a + b; })(); };
      Object.defineProperty(P.prototype, "got", { get: function () { return function () { return 4; }; } });
      function test() { var p = new P(1, 2), k = "sum"; return [p.count(1, 2), p.dflt(1, 2), p[k](), p["sum"]()].join(); }`,
      ["p.dflt"],
    );
    await check(
      `${POINT} P.prototype.count = function () { return arguments.length; };
      P.prototype.arrow = function (a) { var f = () => this.x + a; return f(); };
      function test() { var p = new P(1, 2); return [p.count(1, 2), p.arrow(5), p["sum"]()].join(); }`,
      ["p.arrow", 'p["sum"]'],
    );
  });

  it("keeps a script's vars properties of the global object where a function gets that object", async () => {
    await check(
      `var g = 1; function self() { return this; } ${POINT}
      function test() { var p = new P(1, 2); self().g = 5; return [g, p.sum(), self().out === undefined].join(); }`,
      [], // `P` is a property of that object too
    );
    await check(
      `var g = 1; function plain() { return this.g; } ${POINT} P.prototype.via = function () { return plain(); };
      function test() { var p = new P(1, 2); g = 6; return p.via(); }`,
      ["p.via"],
    );
  });

  it("knows what a store through the global object puts into a var or a function of a script", async () => {
    const stores = {
      "by name": `globalThis.g = "q";`,
      "by the this of a function": `(function () { this.g = "q"; })();`,
      "by an arrow's this": `arrow();`,
      "by a computed key": `globalThis[key] = "q";`,
      "in a helper": `store(globalThis, "q");`,
      "with defineProperty": `Object.defineProperty(globalThis, "g", { value: "q" });`,
      "in an instance": `globalThis.held.x = "q"; g = held.x;`,
    };
    for (const [how, code] of Object.entries(stores))
      expect(
        (
          await run(`function P(x) { this.x = x; } P.prototype.get = function () { return this.x; };
        var g = 1, key = "g", held = new P(1), arrow = () => { this.g = "q"; };
        function store(object, value) { object.g = value; }
        function test() { ${code} return g + new P(g).x + new P(g).get(); }`)
        ).answer,
        how,
      ).toBe("qqq");
  });

  it("knows that the host can store in an exported variable", async () => {
    const reader = `function P(x) { this.x = x; } P.prototype.half = function () { return this.x / 2; };
      export function read(): number { return J + new P(J).half(); }`;
    for (const code of ["export var J = 4;", "export let J = 4;", "var K = 4; export { K as J };"]) {
      const source = `${code} ${code.includes("K") ? reader.replaceAll("J", "K") : reader} function test() {}`;
      const { exports } = (await WebAssembly.instantiate((await binaryOf(source, "real")) as BufferSource, {}))
        .instance;
      const { J, read } = exports as { J: WebAssembly.Global; read(): number };
      expect(read()).toBe(6);
      J.value = 2 ** 40 + 0.5;
      expect(read()).toBe((2 ** 40 + 0.5) * 1.5);
    }
  });

  it("keeps a string that the method or a closure in it reassigns", async () => {
    await check(
      `function C(s) { this.s = s; }
      C.prototype.own = function (p) { var before = p; p = this.s; before = "x" + before; return before + p; };
      C.prototype.sum = function (p) { p = "x" + p; return p; };
      C.prototype.inner = function (p) { [1].forEach(function () { p = "z"; }); return p + this.s; };
      C.prototype.local = function () { var v = this.s; v = "x" + 1; return v; };
      C.prototype.both = function (p) { [1].forEach(function () { p += "z"; }); p += this.s; return p; };
      function test() { var c = new C("q"); return [c.own("a"), c.sum("b"), c.inner("c"), c.both("d"), c.local()].join(); }`,
      ["c.own", "c.sum", "c.inner", "c.both", "c.local"],
    );
  });

  it("compares a value of a proven type with undefined and null", async () => {
    const tests = ["v === undefined", "undefined !== v", "void 0 === v", "v == undefined", "v === null", "null != v"];
    const cases =
      "(function () { switch (v) { case undefined: return 'none'; case 3: return 'three'; } return 'other'; })()";
    const list = `[${[...tests, cases].join()}].join()`;
    await check(
      `function N(v) { this.v = v; } function S(v) { this.v = v; } function B(v) { this.v = v; }
      N.prototype.of = function (v) { return ${list}; }; N.prototype.own = function () { var v = this.v; return ${list}; };
      S.prototype.of = function (v) { return ${list}; }; B.prototype.of = function (v) { return ${list}; };
      function test() { var n = new N(3), s = new S("s"), b = new B(true);
        return [n.of(3), n.own(), s.of(s.v), b.of(b.v)].join(" "); }`,
      ["b.of", "n.of", "n.own", "s.of"],
    );
  });

  it("keeps a top-level loop variable in the type of its global", async () => {
    await check(
      `${POINT} var seen = []; for (var i = 0, list = [9, 10]; i < list.length; i += 1) { var each = list[i]; seen[each] = true; }
      function test() { var p = new P(1, 2); p.move(3); return [p.x, seen.length].join(); }`,
      ["p.move"],
    );
  });

  it("gives the reads that are left no caches for records where most objects are structs", async () => {
    const program = (code: string) => `${POINT} function R(a, b, c) { this.a = a; this.b = b; this.c = c; }
      function test() { var r = new R(1, 2, 3), n = new String("text"), s = 0; ${code}
        return [Object.keys(r).join(), n.length, r.a + r.b + r.c, s].join(); }`;
    const hasRecords = async (source: string) =>
      Buffer.from(await binaryOf(source, "real")).includes("__create_compact_record");
    // The array keeps them: an object that nothing keeps is not made (#10696).
    const structs = "var all = [new P(1, 2), new P(3, 4), new P(5, 6)]; s = all[n.length % 3].dot(all[1]);";
    const records = "r = new R(1, 2, 3); r = new R(4, 5, 6); r = new R(7, 8, 9);";
    expect(await hasRecords(program(""))).toBe(true);
    expect(await hasRecords(program(structs))).toBe(false);
    expect(await hasRecords(program(structs + records))).toBe(true);
  });
});
