// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9676) More gaps that the staging tests of test262 showed: the first four gave a wrong answer, the others ended at a
// run-time abort. Each agrees with node now.
import { afterAll, describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterAll(yieldToRpc);

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

describe("#9676 more gaps of the staging tests", { timeout: 240_000 }, () => {
  it("Array.from and Array.of construct a built-in `this`", () =>
    agrees(`
      var tag = (v) => Object.prototype.toString.call(v), rows = [];
      function F() { this.z = 1; }
      function attempt(f) { try { rows.push(f()); } catch (e) { rows.push(e.name); } }
      attempt(() => tag(Array.from.call(Date, [])));
      attempt(() => { var d = Array.of.call(Date, 7, 8); return [tag(d), d.getTime(), d.length, d[1]].join(); });
      attempt(() => { var m = Array.from.call(Map, []); m.set(1, 2); return [m.size, m.length].join(); });
      attempt(() => tag(Array.of.call(Object, 1)));
      attempt(() => Array.of.call(String, 1, 2));
      attempt(() => Array.from.call(Symbol, []));
      attempt(() => Array.from.call(F.bind(), [4]).z);
      attempt(() => Array.isArray(Array.from.call(() => 1, [1])) && Array.isArray(Array.of.call(Math.max, 1)));
      var out = rows.join("|");`));

  it("Array.from constructs the only built-in of a program without functions", () =>
    agrees(`var d = Array.from.call(Date, []), out = String(d instanceof Date);`));

  it("a RegExp back reference with u or v does not end inside a surrogate pair", () =>
    agrees(`
      var s = "foo\\uD834bar\\uD834\\uDC00", rows = [];
      [/foo(.+)bar\\1/u, /foo(.+)bar\\1/v, /foo(.+)bar\\1/, new RegExp("foo(.+)bar\\\\1", "u"), new RegExp("foo(.+)bar\\\\1")]
        .forEach((re) => rows.push(re.test(s), re.test("foo\\uD834bar\\uD834x")));
      rows.push(/^(\\uD834)\\1$/u.test("\\uD834\\uD834"), /^(a|(b))\\2$/u.test("a"), /(a)\\1/i.test("aA"));
      ["\\uD834\\uDC00\\uDC00x", "\\uDC00\\uDC00x"].forEach((t) => rows.push(/(?<=\\1(\\uDC00))x/u.test(t)));
      var out = rows.join();`));

  it("a back reference to an empty group matches inside a surrogate pair, where lastIndex may start", () =>
    agrees(`
      var out = [/()\\1/uy, new RegExp("()\\\\1", "uy"), /(?=(x?))\\1\\uDC00?/uy].map((re) => {
        re.lastIndex = 1;
        return re.test("\\uD835\\uDC00");
      }).join();`));

  it("Object.defineProperties of a proxy runs its defineProperty trap", () =>
    agrees(`
      var log = [], t = {}, rows = [];
      var p = new Proxy(t, { defineProperty(o, k, d) {
        log.push(String(k), Object.keys(d).join("-"));
        return k !== "no" && Reflect.defineProperty(o, k, d);
      } });
      function attempt(map) {
        log = [];
        try { rows.push(Object.defineProperties(p, map) === p); } catch (e) { rows.push(e.name); }
        rows.push(log.join());
      }
      attempt({ b: { value: 1, enumerable: true }, [Symbol.iterator]: { value: 3 }, a: { get() { return 5; } } });
      attempt({ x: { value: 1 }, y: 3 });
      attempt({ no: { value: 1 }, after: { value: 1 } });
      attempt(new Proxy({ q: { value: 9 } }, { ownKeys(o) { log.push("keys"); return Reflect.ownKeys(o); } }));
      attempt("ab");
      attempt(undefined);
      attempt(5);
      var bytes = Object.defineProperties(new Uint8Array(2), { 1: { value: 300, writable: true, enumerable: true } });
      var out = rows.concat(t.a, t.b, t.q, bytes[1]).join("|");`));

  it("Reflect.construct of RegExp reads the prototype between the pattern and the conversions", () =>
    agrees(`
      var log = [], rows = [];
      function N() {}
      var nt = Object.defineProperty(function () {}.bind(null), "prototype", {
        get() { log.push("prototype"); return N.prototype; },
      });
      var text = (s) => ({ toString() { log.push(s); return s; } });
      function make(...list) {
        log = [];
        try { var r = Reflect.construct(RegExp, list, nt); rows.push(r instanceof N, RegExp.prototype.test.call(r, "a")); }
        catch (e) { rows.push(e.name); }
        rows.push(log.join());
      }
      make(text("a"), text("g"));
      make({ get source() { log.push("source"); return text("x"); }, get flags() { log.push("flags"); return text("i"); },
        get [Symbol.match]() { log.push("match"); return true; } });
      make(/q/gi);
      make("(");
      var B = RegExp.bind(null, "zz"), P = new Proxy(RegExp, {}), C = RegExp;
      var again = (R, ...list) => new R(...list);
      rows.push(new B("i"), new P("ab", "g"), Reflect.construct(C, [/k/y]), again(RegExp, "s", "m"));
      var out = rows.join("|");`));

  it("Reflect.construct of RegExp copies a pattern that the prototype's getter recompiles", () =>
    agrees(`
      var re = /a/;
      var nt = Object.defineProperty(function () {}.bind(null), "prototype", {
        get() { re.compile("b"); return RegExp.prototype; },
      });
      var out = Reflect.construct(RegExp, [re], nt).source + re.source;`));

  it("new of a bound proxy is the proxy's [[Construct]]", () =>
    agrees(`
      class A { constructor(...list) { this.list = list.join(); this.target = new.target; } }
      var log = [], plain = new Proxy(A, {}), rows = [];
      var trapped = new Proxy(A, { construct(t, list, nt) { log.push(list.join(), nt === trapped); return { k: 1 }; } });
      var B = plain.bind(null, 7), T = trapped.bind(null, 1).bind(null, 2), Again = new Proxy(B, {}).bind(null, 8);
      var o = new B(9), again = new Again();
      rows.push(o.list, o.target === plain, o instanceof A, again.list, new T(3).k, Reflect.construct(T, [4], A).k);
      try { new (new Proxy(() => 1, {}).bind(null))(); } catch (e) { rows.push(e.name); }
      var out = rows.concat(log).join("|");`));

  it("Array.from and a species construct a bound proxy in a program that reads no built-in as a value", () =>
    agrees(`
      class A { constructor(...list) { this.list = list.join(); } }
      var a = [1, 2];
      a.constructor = { [Symbol.species]: new Proxy(class extends Array {}, {}).bind(null) };
      var out = [Array.from.call(new Proxy(A, {}).bind(null, 8), [1, 2]).list, a.map((x) => x).length].join();`));

  it("a proxy's get trap hands on the methods of the iterated object", () =>
    agrees(`
      function* g() { yield 5; yield 6; }
      var log = [], rows = [];
      var bound = (o) => new Proxy(o, { get(t, k) {
        log.push(String(k));
        var v = t[k];
        return typeof v === "function" ? v.bind(t) : v;
      } });
      var [a, b] = bound([1, 2, 3]);
      rows.push(a, b);
      for (var x of bound(g())) rows.push(x);
      for (var [k, v] of bound(new Map([[1, 2]]))) rows.push(k + v);
      rows.push([...bound([3, 4])].length);
      var out = rows.concat(log).join();`));

  it("the same through Reflect.get, in a program that computes no key", () =>
    agrees(`
      var p = new Proxy([1, 2], { get(t, k) { var v = Reflect.get(t, k); return typeof v === "function" ? v.bind(t) : v; } });
      var out = "";
      for (var x of p) out += x;`));
});
