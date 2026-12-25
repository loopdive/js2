// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9317) Classes that extend `Function` or one of its siblings, against Node: what the known texts make, its
// prototype, and the class's own chain through %Function.prototype%.
import { describe, expect, it } from "vitest";
import { preparedLines, printsAsNode } from "./helpers/prepared-print-agreement.js";

const HELD = `
  var GF = Object.getPrototypeOf(function* () {}).constructor;
  var AF = Object.getPrototypeOf(async function () {}).constructor;`;

describe("#9317 a class that extends a function constructor", () => {
  it("makes the function of its texts, with the class's prototype", () =>
    printsAsNode(`
      var secret = 41;
      class Fn extends Function { m() { return this.length; } static s() { return 1; } }
      const f = new Fn("a", "b", "return a + b");
      print([f(2, 3), f.m(), f.name, f.length, Fn.s(), Fn.length, f instanceof Fn, f instanceof Function].join());
      print([new Fn("return secret + 1")(), typeof new Fn()()].join());
      const other = Reflect.construct(Fn, ["return secret + 1"], Array);
      print([other(), Object.getPrototypeOf(other) === Array.prototype].join());
      try { new Fn("return ("); } catch (e) { print(e instanceof SyntaxError); }
      print(JSON.stringify([String(f.toString()), Fn.toString()]));`));

  it("runs a super() that ends its constructor", () =>
    printsAsNode(`
      class Fn extends Function { constructor(v) { if (v) return { v }; super("a", "return a + 1"); } }
      class Sub extends Fn { k() { return 1; } }
      const s = new Sub();
      print([s(1), s.k(), s instanceof Sub, Object.getPrototypeOf(s) === Sub.prototype, new Fn(3).v].join());
      class None extends Function { constructor() {} }
      try { new None(); } catch (e) { print(e instanceof ReferenceError); }`));

  it("is one of a generator or async function", () =>
    printsAsNode(`${HELD}
      class G extends GF {}
      class A extends AF { z() { return 2; } }
      const g = new G("a", "yield a; yield a * 2;");
      print([...g(21)].join()); print([Object.keys(g.prototype).length, g instanceof G, g.name].join());
      const a = new A("return 4");
      print([a.z(), "prototype" in a, Object.getPrototypeOf(A) === AF].join()); a().then((v) => print(v));`));

  it("is another class where the heritage holds something else by then", () =>
    printsAsNode(`
      var x = function () {}, reads = 0;
      const local = (x) => { class F extends x.constructor {} return Object.getPrototypeOf(F) === Array; };
      print(local([]));
      const f = function () {}; Object.defineProperty(f, "constructor", { get() { reads++; return Array; } });
      class G extends f.constructor {} print([Object.getPrototypeOf(G) === Array, reads].join());
      class H extends Object.getPrototypeOf(function () { return eval("1"); }).constructor {}
      print(Object.getPrototypeOf(H) === Function);
      var C = (function () {}).constructor; C = Array; class K extends C {} print(Object.getPrototypeOf(K) === Array);`));

  it("has a prototype that inherits from Function.prototype", () =>
    printsAsNode(`
      class Fn extends Function { m() {} }
      const { prototype } = Fn, keys = [];
      for (const key in prototype) keys.push(key);
      print([Object.getPrototypeOf(Fn) === Function, Object.getPrototypeOf(prototype) === Function.prototype].join());
      print([typeof prototype.call, "bind" in prototype, Object.hasOwn(prototype, "bind"), keys.length].join());
      print([prototype instanceof Function, prototype instanceof Object, Function.prototype.isPrototypeOf(prototype)].join());
      Object.setPrototypeOf(prototype, null); print([Object.getPrototypeOf(prototype), "bind" in prototype].join());
      Object.setPrototypeOf(prototype, { bind: 1 }); print(prototype.bind);`));

  it("stops at a text that is not known", async () => {
    const program = `class Fn extends Function {} var n = 2; print("before"); new Fn("return " + Math.max(n, 1));`;
    await expect(preparedLines(program)).rejects.toThrow(/unreachable/);
  });
});
