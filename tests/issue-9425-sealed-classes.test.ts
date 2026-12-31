// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9425: instances of a class with a constructor and methods are structs, and `new` and its methods direct calls. Each
 * program answers as in the JS engine, whether its class keeps the promises of a struct or not.
 */
import { describe, expect, it } from "vitest";
import { checkStructs } from "./helpers/sealed-claims.js";
import { check, checkCalls, directConstructions, REPORT, run } from "./helpers/sealed-programs.js";

const NODE = `
class N { constructor(l, r) { this.left = l; this.right = r; }
  check() { return this.left ? 1 + this.left.check() + this.right.check() : 1; } }
function make(d) { return d ? new N(make(d - 1), make(d - 1)) : new N(null, null); }
`;
const POINT = `${REPORT}
class P { constructor(x, y) { this.x = x; this.y = y; }
  add(o) { return new P(this.x + o.x, this.y + o.y); }
  text() { return this.x + ":" + this.y; } }
`;

/** The claims about the program hold in a run, its answer is the engine's, and `sealed` have structs. */
async function agrees(source: string, sealed: readonly string[]): Promise<void> {
  const { wrong, structs } = checkStructs(source.replace("function test", "export function test"), "test();");
  expect(wrong).toEqual([]);
  expect(structs).toEqual(sealed);
  await check(source, sealed);
}

describe("#9425 classes with structs", { timeout: 240_000 }, () => {
  it("run the constructor and the methods with direct calls", async () => {
    const source = `${NODE} function test() { return make(5).check(); }`;
    await agrees(source, ["N"]);
    await checkCalls(source, ["make(5).check", "this.left.check", "this.right.check"]);
    expect(await directConstructions(source)).toEqual(["new N(make(d - 1), make(d - 1))", "new N(null, null)"]);
  });

  it("make instances in methods, also static ones", async () => {
    const source = `${POINT}
      class Q { constructor(v) { this.v = v; } static of(v) { return new Q(v); } twice() { return Q.of(this.v * 2); } }
      function test() { return [new P(1, 2).add(new P(0.5, 3)).text(), Q.of(4).twice().v].join(); }`;
    await agrees(source, ["P", "Q"]);
    await checkCalls(source, ["Q.of(4).twice", "new P(1, 2).add", "new P(1, 2).add(new P(0.5, 3)).text"]);
  });

  it.each([
    ["missing and further arguments", `return new P(1).text() + new P().text() + new P(1, 2, 3).text();`],
    [
      "names, lengths, keys and instanceof",
      `var p = new P(1, 2);
      return [p instanceof P, {} instanceof P, p instanceof Object, P.name, P.length, P.prototype.add.name,
        P.prototype.add.length, Object.keys(P.prototype).length, p.constructor === P, typeof P, typeof p,
        p.add === P.prototype.add, Object.getOwnPropertyNames(P.prototype).join("|")].join();`,
    ],
    [
      "a call without new",
      `t(function () { return P(1, 2); }); t(function () { return P.call({}, 1, 2); }); return out + new P(1, 2).text();`,
    ],
    [
      "a method as a value",
      `var f = P.prototype.text; t(function () { return f(); }); return out + f.call({ x: 1, y: 2 }) + f.call(new P(3, 4));`,
    ],
    ["new of a method", `var p = new P(1, 2); t(function () { return new p.text(); }); return out + p.text();`],
    ["undefined before the dot", `var p; t(function () { return p.text(); }); p = new P(1, 2); return out + p.text();`],
    ["a property that no instance has", `var p = new P(1, 2); return String(p.z) + (p.toString === {}.toString);`],
    ["null and strings in a field", `return new P(null, "a").text() + new P("b", null).text() + new P(1, 2).text();`],
  ])("keep %s", (_, body) => agrees(`${POINT} function test() { ${body} }`, ["P"]));

  it("evaluate the class, the arguments, the prototype and the body in this order", () =>
    agrees(
      `var log = ""; function say(s, v) { log += s; return v; }
      class L { constructor(a, b) { log += "c"; this.a = a; this.b = say("d", b); } sum(q, r) { log += "m"; return this.a + this.b + q + r; } }
      function test() { var got = new L(say("1", 1), say("2", 2)).sum(say("3", 3), say("4", 4)); return log + got; }`,
      ["L"],
    ));

  it("throw for a class that is not there yet, before the arguments", () =>
    agrees(
      `${REPORT} function early() { return new E(out.push("argument")).v; }
      t(function () { return early(); });
      class E { constructor(v) { this.v = v; } }
      t(function () { return early(); });
      function test() { return out.join(); }`,
      ["E"],
    ));

  it("throw from a constructor and a method", () =>
    agrees(
      `${REPORT} class F { constructor(n) { if (n < 0) throw new TypeError("no"); this.n = n; }
        half() { if (this.n % 2) throw new TypeError("odd"); return this.n / 2; } }
      function test() { t(function () { return new F(-1).n; }); t(function () { return new F(3).half(); });
        t(function () { return new F(4).half(); }); return out.join(); }`,
      ["F"],
    ));

  it("run strict code: `this` stays undefined, and a frozen name throws", () =>
    agrees(
      `${REPORT} class S { constructor(n) { this.n = n; } own() { return (function () { return this === undefined; })(); }
        name() { t(function () { S = 1; }); try { S = 2; } catch (e) { return e instanceof TypeError; } return "none"; } }
      function test() { var s = new S(1); return [s.own(), s.name(), out.join()].join(); }`,
      [],
    ));

  it("keep a closure, a loop, a reassigned parameter and an early return", () =>
    agrees(
      `class C { constructor(n) { this.n = n; }
        each(f) { for (var i = 0; i < this.n; i++) f(i); return this; }
        adder() { return (m) => this.n + m; }
        clamp(m) { if (m > this.n) m = this.n; return m; }
        find(k) { for (let i = 0; i < this.n; i++) { if (i === k) return i; } } }
      function test() { var c = new C(3), s = 0; c.each(function (i) { s += i; });
        return [s, c.adder()(4), c.clamp(9), c.clamp(1), c.find(2), c.find(7)].join(); }`,
      ["C"],
    ));

  it("tell two classes apart that have one method each", async () => {
    const source = `class A { constructor(v) { this.v = v; } area() { return this.v; } }
      class B { constructor(v, w) { this.v = v; this.w = w; } area() { return this.v * this.w; } }
      function test() { var all = [new A(2), new B(3, 4), new A(0.5)], s = 0;
        for (var i = 0; i < all.length; i++) s += all[i].area(); return s; }`;
    await agrees(source, ["A", "B"]);
    await checkCalls(source, ["all[i].area"]);
  });

  it("read an instance by a parent class's constructor and methods", () =>
    agrees(
      `${POINT} class D extends P { constructor(x) { super(x, 1); this.z = 3; } text() { return super.text() + this.z; } }
      function test() { var d = new D(5), p = new P(1, 2);
        return [d.text(), p.text(), d.add(p).text(), p.add(d).text(), d instanceof P, p instanceof D].join(); }`,
      ["D", "P"],
    ));

  it("give a returned call its frame", async () => {
    const source = `class T { constructor(n) { this.n = n; } down(k) { return k ? this.down(k - 1) : this.n; } }
      function test() { return new T(7).down(200000); }`;
    expect(await run(source)).toEqual({ answer: "7", sealed: ["T"] });
  });
});

describe("#9425 what a struct cannot promise", { timeout: 240_000 }, () => {
  const body = `return [p.add(new P(3, 4)).text(), p.text(), p instanceof P].join();`;
  it.each([
    // The compiler refuses a program that writes the class's own binding (#7842).
    [
      "a variable of the class that gets another function",
      `var K = P; function F(x) { this.x = x; } for (var i = 0; i < 2; i++) { out.push(new K(i, i).x, new K(1) instanceof P); K = F; }`,
    ],
    [
      "a variable of the class that is undefined first",
      `var K; t(function () { return new K(1, 2).x; }); K = P; t(function () { return new K(1, 2).x; });`,
    ],
    ["a method replaced after the first instance", `P.prototype.text = function () { return "new" + this.x; };`],
    ["a method deleted", `delete P.prototype.text; Object.prototype.text = function () { return "o"; };`],
    ["a method of the instance itself", `p.text = function () { return "own"; };`],
    ["a further property", `p.z = 1; out.push(p.z, Object.keys(p).join());`],
    ["a computed key", `var k = "x"; p[k] = 9; out.push(p["y"], p[k]);`],
    ["a deleted property", `delete p.x; out.push("x" in p, p.x);`],
    ["Object.keys and JSON", `out.push(Object.keys(p).join(), JSON.stringify(p));`],
    ["Reflect.construct", `var r = Reflect.construct(P, [5, 6]); out.push(r.text(), r instanceof P);`],
    [
      "Reflect.construct with another prototype",
      `function O() {} var r = Reflect.construct(P, [5, 6], O); out.push(r.x, r instanceof P, r instanceof O);`,
    ],
    [
      "another prototype of the instance",
      `Object.setPrototypeOf(p, { text: function () { return "t"; }, add: P.prototype.add });`,
    ],
    ["Symbol.hasInstance", `Object.defineProperty(P, Symbol.hasInstance, { value: function () { return "yes"; } });`],
    ["a spread argument", `var a = [7, 8]; out.push(new P(...a).text());`],
    ["a class passed on", `function mk(C, v) { return new C(v, v); } out.push(mk(P, 1).text(), mk(Array, 2).length);`],
    [
      "an accessor defined later",
      `Object.defineProperty(P.prototype, "sum", { get: function () { return this.x + this.y; } }); out.push(p.sum);`,
    ],
    [
      "a store in the prototype that is read-only",
      `t(function () { "use strict"; P.prototype = {}; return "stored"; });`,
    ],
    ["conversions", `out.push(p + "", p == "x", String(p));`],
  ])("keep %s", async (_, change) => {
    const source = `${POINT} function test() { var p = new P(1, 2); ${change} out.push((function () { ${body} })()); return out.join(); }`;
    const { wrong, structs } = checkStructs(source.replace("function test", "export function test"), "test();");
    expect(wrong).toEqual([]);
    await check(source, structs);
  });

  it.each([
    [
      "a field that holds a function",
      `class A { n = () => 2; constructor(v) { this.v = v; } get2() { return this.v + this.n(); } }`,
    ],
    [
      "a test for a private name",
      `class A { #n; constructor(v) { this.#n = v; this.v = v; } get2() { return #n in this; } }`,
    ],
    ["a computed name", `class A { constructor(v) { this.v = v; } ["get" + String(2)]() { return this.v; } }`],
    ["new.target", `class A { constructor(v) { this.v = v; this.t = new.target === A; } get2() { return this.t; } }`],
    ["arguments", `class A { constructor(v) { this.v = arguments.length; } get2() { return this.v; } }`],
    [
      "a default that makes a function",
      `class A { constructor(v, f = () => v) { this.v = f(); } get2() { return this.v; } }`,
    ],
    [
      "a pattern with a default",
      `class A { constructor({ length = 1 }) { this.v = length; } get2() { return this.v; } }`,
    ],
    ["no constructor", `class A { get2() { return 2; } }`],
    [
      "another object from the constructor",
      `class A { constructor(v) { this.v = v; return { get2() { return v; } }; } }`,
    ],
  ])("give a class with %s no struct", (_, source) =>
    agrees(`${source} function test() { return [new A("abc").get2(), new A(1).get2()].join(); }`, []),
  );

  it.each([
    // (#9664) The read does not look at `this`.
    ["super", `class A { constructor(v) { this.v = v; } get2() { return typeof super.toString + this.v; } }`],
    ["a class expression", `var A = class { constructor(v) { this.v = v; } get2() { return this.v; } };`],
    [
      "a setter that makes a function",
      `class A { constructor(v) { this.v = v; } set w(v) { this.v = (function () { return v; })(); } get2() { this.w = 5; return this.v; } }`,
    ],
  ])("give a class with %s a struct all the same", (_, source) =>
    agrees(`${source} function test() { return [new A("abc").get2(), new A(1).get2()].join(); }`, ["A"]),
  );

  // (#9150) A static block runs with the class and not with its instances.
  it("give the instances of a class with a static block a struct", () =>
    agrees(
      `class A { static { A.k = 1; } constructor(v) { this.v = v; } get2() { return this.v + A.k; } }
       function test() { return [new A("abc").get2(), new A(1).get2()].join(); }`,
      ["A"],
    ));
});
