// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9589: storing under a setter of a class whose instances are structs is a direct call. */
import { describe, expect, it } from "vitest";
import { checkStructs } from "./helpers/sealed-claims.js";
import { check, engineAnswerOf, run, textOf } from "./helpers/sealed-programs.js";

const ANGLE = `class Angle { constructor(d = 0) { this._d = d; this.changes = 0; } get d() { return this._d; } set d(v) { this._d = v; this.changed(); }
  changed() { this.changes++; } }`;

const report = (...reads: string[]): string =>
  `function t(f) { try { return String(f()); } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }
   function test() { return [${reads.map((read) => `t(function () { ${read.includes("return") ? read : `return ${read}`}; })`).join()}].join(); }`;

async function agrees(source: string, sealed: readonly string[]): Promise<void> {
  expect(checkStructs(`${source}\nexport { test };`, "test();")).toMatchObject({ wrong: [], thrown: undefined });
  await check(source, sealed);
}

describe("#9589 setters of classes", { timeout: 120_000 }, () => {
  it("run directly, and the store gives the value that was stored", () =>
    agrees(
      `${ANGLE} var a = new Angle(1);
       ${report("a.d = 5", "a.d", "a.changes", "(a.d = a.d = 7) + a.d", "a.changes", 'a["d"] = 2', "a.d")}`,
      ["Angle"],
    ));

  it("run once with their getter for compound stores and updates", () =>
    agrees(
      `${ANGLE} var a = new Angle(1);
       ${report("a.d += 5", "a.d++", "++a.d", "a.d", "a.changes", "a.d ||= 9", "a.d &&= 0", "a.d ||= 4", "a.d ??= 1", "a.d", "a.changes")}`,
      ["Angle"],
    ));

  it("leave no generic store in the caller", async () => {
    const source = `${ANGLE} function turn(a) { for (var i = 0; i < 9; i++) a.d = a.d + i; return a.changes; }
      function test() { return String(turn(new Angle(3))); }`;
    expect(await run(source)).toEqual({ answer: "9", sealed: ["Angle"] });
    expect(await textOf(source, "turn")).not.toMatch(/member_set|set_with_property|member_get/);
  });

  it("are found on a parent, and replaced by the accessors of a child", () =>
    agrees(
      `class A { constructor(n) { this.n = n; } get v() { return this.n; } set v(x) { this.n = x; } }
       class B extends A { constructor(n) { super(n); this.m = 1; } set v(x) { this.n = -x; } }
       class C extends A { constructor(n) { super(n); this.k = 2; } get v() { return "c" + this.n; } set v(x) { this.n = x / 2; } }
       class D extends A { constructor(n) { super(n); this.j = 2; } }
       var all = [new A(1), new B(2), new C(3), new D(4)];
       function test() { var out = []; for (var i = 0; i < 4; i++) { all[i].v = 10 + i; out.push(all[i].v, all[i].n); } return out.join(); }`,
      ["A", "B", "C", "D"],
    ));

  it("stand beside fields, inherited values and other objects under the same key", () =>
    agrees(
      `class A { constructor() { this.a = 1; } set key(v) { this.a = v; } }
       class B { constructor() { this.key = "field"; } }
       class C { constructor() { this.c = 1; } get key() { return "g"; } }
       function store(o) { "use strict"; o.key = 5; return o.key; }
       ${report("store(new A)", "store(new B)", "store(new C)", "store({})", "store(null)", "store(undefined)", 'store("text")')}`,
      ["A", "B", "C"],
    ));

  it("evaluate the value before a receiver that is null throws", () =>
    agrees(
      `${ANGLE} var log = 0; class Box { constructor(a) { this.a = a; } } var full = new Box(new Angle(1)), empty = new Box(null);
       ${report("empty.a.d = (log = 3)", "log", "full.a.d = (log = 4)", "log", "full.a.d", "empty.a === null")}`,
      ["Angle", "Box"],
    ));

  it.each([
    [
      "values of several types",
      "set w(v) { this.n = v; }",
      "[a.w = 'x', a.n, a.w = null, a.n, a.w = undefined, a.n, a.w = 1.5, a.n]",
    ],
    ["a default", "set w(v = 8) { this.n = v; }", "[a.w = undefined, a.n, a.w = 3, a.n]"],
    ["a parameter that it writes", "set w(v) { v = v * 2; this.n = v; }", "[a.w = 3, a.n]"],
    ["a result", "set w(v) { this.n = v; return 99; }", "[a.w = 3, a.n]"],
    [
      "an error",
      "set w(v) { if (v > 1) throw new TypeError('no'); this.n = v; }",
      "[t(function () { return a.w = 3; }), a.n, a.w = 1, a.n]",
    ],
    ["a store in itself", "set w(v) { this.n = v; if (v > 0) this.w = v - 1; }", "[a.w = 5, a.n]"],
    ["a pattern", "set w(v) { this.n = v; }", "[([a.w] = [4], a.n), ({ x: a.w } = { x: 5 }, a.n)]"],
    [
      "a loop head",
      "set w(v) { this.n += v; }",
      "[(function () { for (a.w of [1, 2, 3]); return a.n; })(), (function () { for (a.w in { k: 1 }); return a.n; })()]",
    ],
    ["Object.assign", "set w(v) { this.n = v; }", "[Object.assign(a, { w: 4 }).n]"],
    ["a pattern as parameter", "set w([v]) { this.n = v; }", "[(a.w = [6], a.n)]"],
    ["`arguments`", "set w(v) { this.n = arguments.length + arguments[0]; }", "[(a.w = 6, a.n)]"],
    ["a function inside", "set w(v) { this.f = function () { return v; }; }", "[(a.w = 6, a.f())]"],
    [
      "a private pair",
      "get #p() { return this.n; } set #p(v) { this.n = v + 1; } set w(v) { this.#p = v; this.#p += 1; }",
      "[(a.w = 6, a.n)]",
    ],
    [
      "a private setter alone",
      "set #p(v) { this.n = v + 1; } set w(v) { this.#p = v; } r() { return this.#p; }",
      "[(a.w = 6, a.n), t(function () { return a.r(); })]",
    ],
    [
      "a private getter that is stored",
      "get #p() { return 1; } set w(v) { this.#p = v; }",
      "[t(function () { return a.w = 6; }), a.n]",
    ],
    ["a static setter", "static set w(v) { A.k = v; }", "[(A.w = 6, A.k), a.n]"],
    [
      "another setter in its place",
      "set w(v) { this.n = v; }",
      "[(a.w = 2, a.n), (Object.defineProperty(A.prototype, 'w', { set(v) { this.n = -v; } }), a.w = 3, a.n)]",
    ],
    ["a deleted setter", "set w(v) { this.n = v; }", "[(a.w = 2, a.n), (delete A.prototype.w, a.w = 3, a.n), a.w]"],
    [
      "a property of its own",
      "set w(v) { this.n = v; }",
      "[(Object.defineProperty(a, 'w', { value: 7, writable: true }), a.w = 3, a.n), a.w]",
    ],
    [
      "a computed name out of several",
      "set [c](v) { this.n = v; }",
      "[(a['false'] = 3, a.n), a['false'], (a['true'] = 8, a.n), a['true']]",
    ],
    [
      "a pair with a computed name out of several",
      "get [c]() { return this.n; } set [c](v) { this.n = v; }",
      "[(a['false'] = 3, a.n), (a['true'] = 8, a.n), a['false'], a['true']]",
    ],
    ["a computed name", "set ['x' + 1](v) { this.n = v; }", "[(a.x1 = 4, a.n)]"],
  ])("answer as the engine with %s", async (_, member, answers) => {
    const source = `var c = [1, 2].length > 1; class A { constructor() { this.n = 1; } get v() { return this.n; } ${member} } var a = new A;
      function t(f) { try { return f(); } catch (e) { return e.name; } }
      function test() { return ${answers}.join(); }`;
    expect(checkStructs(`${source}\nexport { test };`, "test();")).toMatchObject({ wrong: [], thrown: undefined });
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });

  it("are no accessors of a child whose name can be another one", () =>
    agrees(
      `var c = [1, 2].length > 1;
       class A { constructor() { this.n = 1; } get false() { return "a" + this.n; } set false(v) { this.n = v; } }
       class B extends A { constructor() { super(); this.m = 1; } get [c]() { return "b"; } }
       var b = new B; ${report('b["false"] = 3', "b.n", 'b["false"]', 'b["true"]')}`,
      [],
    ));

  it("run other setters and create fields", () =>
    agrees(
      `class A { constructor() { this.n = 1; this.b = 0; } set v(x) { this.n = x; this.w = x * 2; } set w(x) { this.b = x; } }
       class B { constructor() { this.n = 1; } set v(x) { this.late = x; } }
       var a = new A, b = new B; ${report("a.v = 4", "a.n", "a.b", "b.late", "b.v = 5", "b.late")}`,
      ["A", "B"],
    ));

  it("give way to a property that code makes in the object itself", () =>
    agrees(
      `class A { constructor() { this.a = 1; this.v = 2; } get v() { return "g" + this.a; } set v(x) { this.a = x; } }
       class Field extends A { v = 5; constructor() { super(); this.f = this.a; } }
       class Plain { constructor() { this.p = 1; } }
       class Super extends Plain { constructor() { super(); this.s = 1; } get w() { return "g"; } set w(x) { this.s = x; super.w = x + 1; } }
       class Late extends A { constructor() { super(); this.l = 3; } }
       var f = new Field, s = new Super, l = new Late;
       ${report("f.v", "f.a", "f.v = 9", "f.a + f.v", "s.w = 4", "s.w", "s.s", "l.v", "l.v = 8", "l.a", "Object.keys(f)", "Object.keys(l)", "Object.keys(s)")}`,
      [],
    ));

  it("run the fields of a class before the defaults of its constructor", () =>
    agrees(
      `var log = ""; function l(v) { log += v; return v; }
       class A { x = l(1); constructor(a = l(2)) { this.a = a; l(this.x + this.a); } } class B extends A { y = l(4); constructor(b = l(5)) { super(); this.b = b; } }
       ${report("new A().a", "new B().y", "new A(7).x", "log")}`,
      ["A", "B"],
    ));

  it("are missing beside a getter: the store does nothing, and in strict code it throws", () =>
    agrees(
      `class A { constructor() { this.n = 0; } get x() { return this.n + 1; } }
       class B extends A { constructor() { super(); this.b = 1; } } class C { constructor() { this.x = 5; } }
       class S { constructor() { this.s = 0; } get x() { return this.s; } set x(v) { this.s = v * 2; } }
       var a = new A(), all = [new A(), new B(), new C(), new S()];
       function plain(o) { o.x = 9; return o.x; } function strict(o) { "use strict"; o.x = 7; return o.x; }
       function every(f) { return all.map(function (o) { try { return f(o); } catch (e) { return e instanceof TypeError; } }).join(); }
       ${report("plain(a)", "a.x = 4", "a.x++", "a.x", "a.x += 3", "a.x ||= 8", "a.x &&= 6", "every(plain)", "every(strict)", "strict(a)", "plain(null)", "strict(undefined)")}`,
      ["A", "B", "C", "S"],
    ));

  it("take other types than their getter gives", () =>
    agrees(
      `class A { constructor() { this.log = ""; } set v(x) { this.log = "set" + x; } get v() { return "got" + this.log; } }
       class B { constructor() { this.n = 1; } set v(x) { this.n = x + 1; } get v() { return 0; } }
       var a = new A(), b = new B(), c = new B();
       ${report("a.v = 4", "a.v", "a.v = true", "a.v", 'b.v = "s"', "b.n", "b.v", "c.v = 2", "c.n", "c.v = null", "c.n")}`,
      ["A", "B"],
    ));
});
