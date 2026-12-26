// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9530: the private elements and the fields of a class whose instances are structs are slots and direct calls. */
import { describe, expect, it } from "vitest";
import { check, checkModules, engineAnswerOf, run, textOf } from "./helpers/sealed-programs.js";

const COUNTER = `class Counter { #n = 0; #step; constructor(step) { this.#step = step; }
  add() { this.#n += this.#step; return this; } get n() { return this.#n; } same(o) { return this.#n === o.#n; } }`;

const report = (...reads: string[]): string =>
  `function t(f) { try { return String(f()); } catch (e) { return e instanceof TypeError ? "TypeError" : "other"; } }
   function test() { return [${reads.map((read) => `t(function () { return ${read}; })`).join()}].join(); }`;

describe("#9530 private fields", { timeout: 120_000 }, () => {
  it("are read, stored and updated", () =>
    check(
      `${COUNTER} var a = new Counter(2), b = new Counter(3); ${report("a.add().add().n", "b.add().n", "a.same(b)", "a.same(a)", "b.n")}`,
      ["Counter"],
    ));

  it("leave no generic read in the caller", async () => {
    const source = `${COUNTER} function total(a) { var sum = 0; for (var i = 0; i < 9; i++) sum += a.n; return sum; }
      function test() { return String(total(new Counter(2).add())); }`;
    expect(await run(source)).toEqual({ answer: "18", sealed: ["Counter"] });
    expect(await textOf(source, "total")).not.toMatch(/member_get|get_with_property|private/);
  });

  it("start with the values of their initializers, in order, before the constructor", () =>
    check(
      `var log = []; function note(x) { log.push(x); return x; } var x = "outer";
       class A { #a = note(1); b = this.#a + note(1); "c" = note(x); d; constructor(x) { note("ctor" + x + this.d); this.#a = x; } get a() { return this.#a; } }
       var o = new A("in"); ${report("o.a", "o.b", "o.c", "o.d", "log.join('-')")}`,
      ["A"],
    ));

  it("are there where the constructor does not mention this", () =>
    check(
      `var n = 0; class A { #x = 1; constructor() { n++; } get x() { return this.#x; } } class B extends A { y = 2; constructor() { super(); } }
       var a = new A(), b = new B(); ${report("a.x", "b.x + b.y", "n")}`,
      ["A", "B"],
    ));

  it("need no constructor", () =>
    check(
      `class Stack { #items = []; #size = 0; push(x) { this.#items.push(x); return ++this.#size; } get size() { return this.#size; } last() { return this.#items[this.#size - 1]; } }
       class Named extends Stack { #name = "n" + this.push(0); label() { return this.#name + this.size; } }
       var s = new Stack(1, 2), n = new Named(3); ${report("s.push(4)", "s.push('x')", "s.last()", "s.size", "n.push(1)", "n.label()")}`,
      ["Named", "Stack"],
    ));

  it("hand the arguments to the parent of a class without a constructor", () =>
    check(
      `class A { constructor(a, b) { this.a = a; this.b = b; } } class B extends A { c = this.a + 1; }
       var o = new B(1, "z", 3), p = new B(5); ${report("o.a", "o.b", "o.c", "p.b", "p.c")}`,
      ["B"],
    ));

  it("come after super() in a derived class", () =>
    check(
      `var log = []; class A { #x = 1; constructor(k) { log.push("A" + k); this.k = k; } get x() { return this.#x; } }
       class B extends A { #y = this.k * 2; constructor(k) { super(k + 1); log.push("B" + this.#y); this.#y++; } get y() { return this.#y; } }
       var b = new B(4); ${report("b.x", "b.y", "b.k", "log.join()")}`,
      ["B"],
    ));

  it("leave a parent's instances structs where those of a derived class are none", () =>
    check(
      `class A { #x = 1; k = 2; get x() { return 5; } } class B extends A { y = 3; constructor() { super(); this.z = 4; } }
       var a = new A(), b = new B(); ${report("Object.keys(b).join()", "a.x", "a.k", "b.k + b.y")}`,
      ["A"],
    ));

  it("run with a source map", async () => {
    const source = `${COUNTER} class More extends Counter { extra = 4; } function test() { return new More(2).add().n; }`;
    expect(await run(source, "real", { sourceMap: true })).toEqual({ answer: "2", sealed: ["More"] });
  });

  it("throw on null, undefined and other objects", () =>
    check(
      `class A { #x = 1; static of(o) { return o.#x; } static set(o) { o.#x = 2; return 0; } static maybe(o) { return o?.#x; } }
       var a = new A(), none = null, later; ${report("A.of(a)", "A.of(none)", "A.of(later)", "A.set(none)", "A.maybe(later)", "A.set(a)", "A.of(a)")}`,
      ["A"],
    ));

  it("are no struct's where something else reaches them", () =>
    check(
      `class A { #x = 1; static of(o) { return o.#x; } } class C { #x = 3; get() { return this.#x; } }
       var a = new A(), c = new C(); ${report("A.of(a)", "A.of({})", "A.of(5)", "c.get()")}`,
      ["C"],
    ));

  it("are no struct's where the instance of another class reaches them", () =>
    check(
      `class A { #x = 1; static of(o) { return o.#x; } } class C { #x = 3; get() { return this.#x; } }
       var a = new A(), c = new C(); ${report("A.of(a)", "A.of(c)", "c.get()")}`,
      [],
    ));

  it("stay apart from ordinary keys and from those of a parent with one name", () =>
    check(
      `class A { #x = 1; "#x" = 2; get() { return this.#x + "," + this["#x"]; } }
       class B { #x = 1; b() { return this.#x; } } class C extends B { #x = 2; c() { return this.#x; } }
       class D { #x = 1; get() { this["#x"] = 9; return this.#x; } }
       var a = new A(), c = new C(), d = new D(); ${report("a.get()", "c.b()", "c.c()", "d.get()")}`,
      [],
    ));

  it("are missing while the parent's constructor runs", () =>
    check(
      `class A { constructor() { this.early = this.look(); } look() { return 0; } }
       class B extends A { #y = 1; look() { try { return this.#y; } catch (e) { return e instanceof TypeError; } } }
       class C extends A { #m() { return 1; } z = 1; look() { try { return this.#m(); } catch (e) { return e instanceof TypeError; } } }
       var b = new B(), c = new C(); ${report("b.early", "b.look()", "c.early", "c.look()")}`,
      [],
    ));

  it("are not made by a store that comes too early", () =>
    check(
      `class A { constructor(v) { this.early = this.init(v); } init() { return 0; } }
       class B extends A { #y = 1; init() { try { this.#y = 5; return 0; } catch (e) { return e instanceof TypeError; } } get() { return this.#y; } }
       class C extends A { #y = 2; init(v) { try { if (v > 5) this.#y = v; return 0; } catch (e) { return e instanceof TypeError; } } get() { return this.#y; } }
       class D { a = this.set(); #b = 1; set() { try { this.#b = 2; return 0; } catch (e) { return e instanceof TypeError; } } get() { return this.#b; } }
       var b = new B(), c = new C(9), d = new D(); ${report("b.early", "b.get()", "c.early", "c.get()", "d.a", "d.get()")}`,
      [],
    ));

  it("can be asked for with in", () =>
    check(
      `class A { #x = 1; static has(o) { return #x in o; } y() { return this.#x; } } var a = new A(); ${report("A.has(a)", "A.has({})", "A.has(1)", "a.y()")}`,
      [],
    ));

  it("include methods and getters that only run", () =>
    check(
      `class A { #n = 2; #twice(k) { return this.#n * k; } get #half() { return this.#n / 2; } all() { return this.#twice(3) + this.#half; } }
       class B extends A { m = 1; #own() { return this.m; } go() { return this.#own() + this.all(); } }
       var a = new A(), b = new B(); ${report("a.all()", "b.go()")}`,
      ["A", "B"],
    ));

  it("exclude methods that are taken as values or stored to, and getters that are stored to", () =>
    check(
      `class A { #m() { return 1; } take() { return this.#m; } } class B { #m() { return 1; } set() { this.#m = 2; } call() { return this.#m(); } }
       class C { #v = 0; set #w(v) { this.#v = v; } put(v) { this.#w = v; return this.#v; } }
       class D { get #g() { return 1; } set() { this.#g = 2; } }
       var a = new A(), b = new B(), c = new C(), d = new D(); ${report("a.take()()", "b.set()", "b.call()", "c.put(4)", "d.set()")}`,
      ["C"],
    ));

  it("are targets of every assignment", () =>
    check(
      `class A { #x = 1; #y = null; #f = null; run() { [this.#x, this.#y] = [2, 3]; ({ q: this.#x } = { q: this.#x + 5 }); this.#x++; --this.#x; this.#x **= 2; this.#y ??= 8; this.#f ||= "f"; for (this.#y of [6, 7]); return [this.#x, this.#y, this.#f].join(":"); }
         go(f) { this.#f = f; return this.#f(4); } self() { this.#f = function () { return this === a; }; return this.#f(); } }
       var a = new A(); ${report("a.run()", "a.go(function (x) { return x + 1; })", "a.self()", "a.run()")}`,
      ["A"],
    ));

  it("keep a class general whose fields hold functions", () =>
    check(`class A { #n = 1; next = () => ++this.#n; } var a = new A(), f = a.next; ${report("f()", "a.next()")}`, []));

  it("work across modules, on linear memory too", async () => {
    await checkModules(
      {
        "ledger.mjs": `${COUNTER} export function open(step) { return new Counter(step); }`,
        "main.mjs": `import { open } from "./ledger.mjs"; export function test() { var a = open(3); a.add().add(); return a.n; }`,
      },
      ["Counter"],
    );
    const source = `${COUNTER} function test() { return new Counter(2).add().n; }`;
    expect(await run(source, "real", { target: "linear" })).toEqual({
      answer: engineAnswerOf(source),
      sealed: ["Counter"],
    });
  });
});
