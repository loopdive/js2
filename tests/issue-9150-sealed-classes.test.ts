// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9150: instances of `class` declarations are structs, and `new`, `super(…)` and their methods are direct calls. */
import { describe, expect, it } from "vitest";
import { checkStructs } from "./helpers/sealed-claims.js";
import { check, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const SHAPES = `
class Shape { constructor(name) { this.name = name; this.n = 0; } count() { this.n++; return this.n; } label() { return this.name + this.count(); } }
class Rect extends Shape { constructor(w, h) { super("r"); this.w = w; this.h = h; } area() { return this.w * this.h; } }
class Square extends Rect { constructor(s) { super(s, s); this.side = s; } label() { return "sq" + this.side + this.count(); } }
class Circle extends Shape { constructor(r) { super("c"); this.r = r; } area() { return 3 * this.r * this.r; } }`;

/** The answer is the engine's, and no claim about the program is wrong in a run. */
async function agrees(source: string): Promise<string[]> {
  const checked = checkStructs(source.replace("function test", "\nexport function test"), "test();");
  expect(checked).toMatchObject({ wrong: [], thrown: undefined });
  const { answer, sealed } = await run(source);
  expect(answer).toBe(engineAnswerOf(source));
  return sealed;
}

describe("#9150 instances of classes are structs", { timeout: 120_000 }, () => {
  it("of a base class, with fields of several types", () =>
    check(
      `class Node2 { constructor(l, r, v) { this.l = l; this.r = r; this.v = v; this.s = "n" + v; this.b = v > 1; }
        sum() { return this.v + (this.l === null ? 0 : this.l.sum()) + (this.r === null ? 0 : this.r.sum()); } }
       function build(d) { return d === 0 ? new Node2(null, null, 0.5) : new Node2(build(d - 1), build(d - 1), d); }
       function test() { var t = build(4); t.v = 7.25; return [t.sum(), t.s, t.b, t.l.b, t instanceof Node2, t.constructor === Node2].join(); }`,
      ["Node2"],
    ));

  it("of classes that extend others, up to three levels", () =>
    check(
      `${SHAPES}
       function test() { var r = new Rect(2, 3.5), s = new Square(4), c = new Circle(2), all = [r, s, c], out = [];
        for (var i = 0; i < 3; i++) out.push(all[i].label(), all[i].area(), all[i].name, all[i].count());
        return out.concat(s instanceof Rect, s instanceof Circle, c instanceof Shape, s.w, s.side).join(); }`,
      ["Circle", "Rect", "Square"],
    ));

  it.each([
    [
      "more and fewer arguments",
      `class A { constructor(a, b) { this.a = a; this.b = b; } }`,
      "[new A(1).b, new A(1, 2, 3).b, new A().a]",
      ["A"],
    ],
    [
      "a constructor that throws half way, and one that leaves its instance",
      `var left; class A { constructor(a) { left = this; this.a = a; if (a > 1) throw "no " + a; this.b = a; } }`,
      "[new A(1).b, caught(function () { return new A(2).a; }), left.a, left.b]",
      ["A"],
    ],
    [
      "a method that another one replaces after an instance",
      `class A { constructor(a) { this.a = a; } get2() { return this.a; } } var first = new A(1);
       function change() { A.prototype.get2 = function () { return -this.a; }; }`,
      "[first.get2(), change(), first.get2(), new A(3).get2()]",
      ["A"],
    ],
    [
      "a field that shadows a method, and `this` handed on",
      `class A { constructor(a) { this.a = a; if (a) this.m = a; } m() { return 1; } self() { return this; } }`,
      "[typeof new A(0).m, new A(4).m, new A(0).self().a, new A(0).m()]",
      ["A"],
    ],
    [
      "a method on null",
      `class A { constructor(a) { this.a = a; } m() { return this.a === null ? 1 : 2; } }`,
      "[caught(function () { return new A(null).a.m(); }), new A(new A(2)).a.m()]",
      ["A"],
    ],
    [
      "arguments of `super` with effects, in order",
      `var log = ""; function l(v) { log += v; return v; } class A { constructor(a, b) { l("A"); this.a = a; this.b = b; } }
       class B extends A { constructor(a) { super(l(a), l("x"), l("y")); l("B"); this.c = this.a; } }`,
      "[new B(1).c, new B(2).b, log]",
      ["B"],
    ],
    [
      "a base class that is also made alone",
      `class A { constructor(a) { this.a = a; } m() { return this.a + this.k(); } k() { return 1; } } class B extends A { constructor() { super(5); this.z = "z"; } k() { return 10; } }`,
      "[new A(1).m(), new B().m(), new B().z]",
      ["A", "B"],
    ],
    [
      "a class whose name is read before its statement",
      `var early = caught(function () { return new A(1).a; }); class A { constructor(a) { this.a = a; } }`,
      "[early, new A(2).a]",
      ["A"],
    ],
    [
      "a call without `new`",
      `class A { constructor(a) { this.a = a; } }`,
      "[caught(function () { return A(1); }), new A(2).a]",
      ["A"],
    ],
    // These keep ordinary objects.
    [
      "`this` in the arguments of `super`",
      `var left; class A { constructor(a) { this.a = a; } m() { return 4; } } class B extends A { constructor(n) { super(this.b); this.b = n; } }
       class C extends A { constructor(n) { super(n > 1 ? this.m() : 4); this.b = n; } } class D extends A { constructor() { super((left = this, 1)); this.b = 1; } }`,
      "[caught(function () { return new B(1).b; }), caught(function () { return new C(2).b; }), new C(1).a, caught(function () { return new D().b; }), left]",
      undefined,
    ],
    [
      "heirs of a function, of a built-in class and of a class without a constructor",
      `function F(a) { this.a = a; } class G {} function S(x) { this.x = x; }
       var s = new S(9); s.x = s.x + s.x + s.x; s.x = s.x + s.x + s.x;
       class F1 extends F { constructor(a) { super(a); this.b = a; } } class F2 extends F1 { constructor(a) { super(a); this.c = a; } }
       class L1 extends Array { constructor(a) { super(); this.b = a; } } class L2 extends L1 { constructor(a) { super(a); this.c = a; } }
       class G1 extends G { constructor(a) { super(); this.b = a; } } class G2 extends G1 { constructor(a) { super(a); this.c = a; } }`,
      "[new F2(1).a, new F2(2).b, new F2(3).c, new L2(4).b, new L2(5).c, new L2(6).length, new G2(7).b, new G2(8).c, s.x]",
      ["G2", "S"],
    ],
    [
      "`super` after another statement",
      `class A { constructor(a) { this.a = a; } } class B extends A { constructor(a) { var t = a + 1; super(t); this.b = t; } }`,
      "[new B(1).a, new B(1).b]",
      [],
    ],
    [
      "constructors that may end without `super`",
      `class A { constructor(a) { this.a = a; } } class B extends A { constructor() {} } class C extends B { constructor() { super(); this.c = 1; } }
       class D extends A { constructor(a) { if (a) super(a); } } class E extends A { constructor() { return undefined; } }
       function made(maker) { return caught(function () { return maker().a; }); }`,
      "[made(() => new B()), made(() => new C()), made(() => new D(0)), new D(1).a, made(() => new E()), new A(2).a]",
      ["A"],
    ],
    [
      "a parent with a result",
      `var o = { x: 1 }; class A { constructor() { return o; } } class B extends A { constructor() { super(); this.y = 2; } }`,
      "[new B().x, o.y]",
      undefined,
    ],
    [
      "fields with initializers",
      `class A { x = 1; constructor(y) { this.y = y; } }`,
      "[new A(2).x, new A(2).y]",
      undefined,
    ],
    [
      "a spread argument",
      `class A { constructor(a, b) { this.a = a; this.b = b; } }`,
      "[new A(...[1, 2]).b, new A(3).a]",
      [],
    ],
    [
      "`super.m()`",
      `class A { constructor(a) { this.a = a; } m() { return this.a; } } class B extends A { constructor() { super(4); this.b = 1; } m() { return super.m() + this.b; } }`,
      "[new B().m(), new A(2).m()]",
      undefined,
    ],
    [
      "private names",
      `class A { #p; constructor(a) { this.#p = a; this.b = 1; } m() { return this.#p; } }`,
      "[new A(3).m(), new A(3).b]",
      undefined,
    ],
    ["`new.target`", `class A { constructor() { this.t = new.target === A; } }`, "[new A().t]", []],
    [
      "a class made by a function",
      `function make(k) { return class { constructor(a) { this.a = a + k; } }; } var X = make(1), Y = make(2);`,
      "[new X(1).a, new Y(1).a]",
      [],
    ],
    [
      "getters",
      `class A { constructor(a) { this.a = a; } get two() { return this.a * 2; } get own() { return this; } } class B extends A { constructor() { super(1); this.b = 2; } get two() { return "b" + this.b; } }`,
      "[new A(3).two, new B().two, new B().own.a]",
      ["A", "B"],
    ],
    ["a setter", `class A { constructor(a) { this.a = a; } set two(b) { this.a = b / 2; } }`, "[new A(3).two]", ["A"]],
  ] as const)("%s", async (_name, code, answer, sealed) => {
    const found = await agrees(
      `function caught(f) { try { return String(f()); } catch (e) { return e instanceof Error ? e.name : "caught " + e; } }
       ${code} function test() { return ${answer}.join(); }`,
    );
    if (sealed) expect(found).toEqual(sealed);
  });
});
