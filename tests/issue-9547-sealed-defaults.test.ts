// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9547: a constructor or function whose parameters have defaults runs with a direct call, and its instances are structs. */
import { describe, expect, it } from "vitest";
import { checkStructs } from "./helpers/sealed-claims.js";
import { check, checkCalls, directConstructions, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const VECTOR = `class V { constructor(x = 0, y = 0) { this.x = x; this.y = y; } add(o, by = 1) { this.x += o.x * by; this.y += o.y * by; return this; } }`;
const CAUGHT = `function caught(f) { try { return f(); } catch (e) { return e instanceof ReferenceError ? "ReferenceError" : "other"; } }`;

const testOf = (code: string, answers: string): string =>
  `${CAUGHT} ${code} function test() { return ${answers}.join(); }`;

describe("#9547 defaults of parameters", { timeout: 120_000 }, () => {
  it.each([
    [
      "missing, undefined and more arguments",
      VECTOR,
      "[new V().x, new V(1).y, new V(undefined, 2.5).x, new V(3, 4, 5).y]",
      ["V"],
    ],
    ["methods", VECTOR, "[new V(1, 2).add(new V(3, 4)).x, new V(1, 2).add(new V(3, 4), 0.5).y]", ["V"]],
    [
      "null takes no default",
      `class A { constructor(a = 7) { this.a = a; } }`,
      "[new A(null).a, new A().a, new A(void 0).a]",
      ["A"],
    ],
    [
      "a default that reads parameters before it",
      `class A { constructor(a, b = a + 1, c = a * b) { this.a = a; this.b = b; this.c = c; } }`,
      "[new A(2).c, new A(2, 5).c, new A(2, 5, 1).c]",
      ["A"],
    ],
    [
      "defaults with effects, in order and only where they are taken",
      `var log = ""; function l(v) { log += v; return v; } class A { constructor(a = l(1), b = l(2)) { l("b"); this.a = a; this.b = b; } }`,
      "[new A().b, new A(5).a, new A(undefined, 6).a, log]",
      ["A"],
    ],
    [
      "a static property as default",
      `class A { constructor(a = 1, order = A.ORDER) { this.a = a; this.order = order; } } A.ORDER = "XYZ";`,
      "[new A().order, new A(1, 'ZYX').order]",
      ["A"],
    ],
    [
      "strings and booleans",
      `class A { constructor(s = "none", b = false) { this.s = s; this.b = b; } }`,
      "[new A().s, new A('x').s, new A('y', true).b, new A().b]",
      ["A"],
    ],
    [
      "an instance as default",
      `${VECTOR} class R { constructor(o = new V(1, 2), d = new V(0, -1)) { this.o = o; this.d = d; } }`,
      "[new R().o.y, new R(new V(9)).o.x, new R().d.y, new R().o === new R().o]",
      ["R", "V"],
    ],
    [
      "an array as default",
      `class A { constructor(x = 1) { this.x = x; } toArray(array = [], offset = 0) { array[offset] = this.x; return array; } }`,
      "[new A(4).toArray()[0], new A(5).toArray([1, 2], 1).join('-')]",
      ["A"],
    ],
    [
      "a parameter that the body writes",
      `class A { constructor(a = 3) { a = a * 2; this.a = a; } m(n = 2) { var s = 0; while (n-- > 0) s += this.a; return s; } }`,
      "[new A().a, new A(1).m(), new A(1).m(5)]",
      ["A"],
    ],
    [
      "a parameter that is always given and gets a value of another type",
      `class A { constructor(a) { this.a = a; } m(n = 2) { if (n > this.a) n = "s" + (this.a + n); this.a = 0; return n; } }`,
      "[new A(1).m(1), new A(1).m(3)]",
      ["A"],
    ],
    [
      "`super` that hands on what is missing",
      `class A { constructor(a = 1, b = 2) { this.a = a; this.b = b; } } class B extends A { constructor(a, c = 9) { super(a); this.c = c; } }`,
      "[new B().a, new B(5).b, new B(5, 6).c, new B().c]",
      ["B"],
    ],
    [
      "a default that throws",
      `class A { constructor(a = missing) { this.a = a; } }`,
      "[caught(function () { return new A().a; }), new A(1).a]",
      ["A"],
    ],
    [
      "values of several types",
      `class A { constructor(a = "s") { this.a = a; } }`,
      "[new A().a, new A(1).a, new A(true).a, new A({ toString: function () { return 'o'; } }).a]",
      ["A"],
    ],
    [
      "a function that makes instances with `new`",
      `function A(a = 1.5) { this.a = a; } A.prototype.twice = function (by = 2) { return this.a * by; };`,
      "[new A().twice(), new A(2).twice(3), A.length, A.prototype.twice.length]",
      ["A"],
    ],
  ])("%s", async (_, code, answers, structs) => {
    const source = testOf(code, answers);
    expect(checkStructs(`${source}\nexport { test };`, "test();")).toMatchObject({ wrong: [], thrown: undefined });
    await check(source, structs);
    // The `new` expressions keep their defaults and still need no general call.
    expect(await directConstructions(source)).not.toEqual([]);
  });

  it.each([
    ["the parameter itself", `class A { constructor(a = a) { this.a = a; } }`],
    ["a parameter after it", `class A { constructor(a = b, b = 1) { this.a = a; } }`],
    ["the body's `var` of the same name", `class A { constructor(a = 1) { var a; this.a = a; } }`],
    [
      "a name around that the body declares too",
      `var v = 5; class A { constructor(a = v) { var v = 2; this.a = a + v; } }`,
    ],
    ["a function", `class A { constructor(b = 1, a = function () { return b; }) { this.a = a(); } }`],
    ["`this`", `function A(a = this) { this.a = a === this; }`],
    ["`arguments`", `function A(a = arguments.length) { this.a = a; }`],
    ["a private field", `class A { static #n = 4; constructor(a = A.#n) { this.a = a; } }`],
    ["a private method", `class A { static #f() { return 4; } constructor(a = A.#f()) { this.a = a; } }`],
    ["a private brand check", `class A { static #n = 4; constructor(a = #n in A) { this.a = a; } }`],
    ["a store in a private field", `class A { static #n = 4; constructor(a = A.#n++) { this.a = a; } }`],
    ["a store", `var n = 0; class A { constructor(a = (n = n + 1)) { this.a = a + n; } }`],
  ])("a default that needs %s answers the same", async (_, code) => {
    const source = testOf(
      code,
      "[caught(function () { return new A().a; }), caught(function () { return new A(1).a; })]",
    );
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });

  it("a private field as the default of a method", async () => {
    const source = testOf(
      `class A { static #n = 4; constructor(a = 1) { this.a = a; } m(k = A.#n) { return k + this.a; } }`,
      "[new A().m(), new A(1).m(2)]",
    );
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });

  it("`arguments` handed on without the defaults", () =>
    check(
      testOf(
        `function A(a, b) { this.a = a; this.b = b; } function B(a = 5, b = 6) { A.apply(this, arguments); this.sum = a + b; }`,
        "[new B().a, new B().sum, new B(1).b, new B(1).sum, new B(undefined, 2).a, new B(3, 4).b]",
      ),
      ["B"],
    ));

  it("a function at its place in an object for good", () =>
    checkCalls(
      testOf(
        `function V(x = 0) { this.x = x; } var tools = { mid: function (a, b = new V(2, 2), t = 0.5) { return (a.x + b.x) * t; } };`,
        "[tools.mid(new V(1)), tools.mid(new V(1), new V(3)), tools.mid(new V(1), undefined, 2)]",
      ),
      ["tools.mid"],
    ));

  it("without arrays, whose program tells no undefined from a missing number", () =>
    check(
      `class A { constructor(a = 4) { this.a = a; } m(k = 1) { return this.a + k; } } function test() { return "" + new A().m() + new A(undefined).m(2) + new A(1).m(); }`,
      ["A"],
    ));

  it("of another type than what is given", () =>
    check(
      `class P { constructor(x = 1) { this.x = x + 1; } } class Q { constructor(x = "d") { this.x = x + "1"; } }
       class R { constructor() { this.r = 1; } text(k = "d") { return k + "1"; } sum(k = 1) { return k + 1; } mixed(k = 1) { return k + 1; }
         grow(k = "d") { k += "1"; return k; } both(k = "d") { return \`\${k}\` + (k < 5) + (k === 4) + (k == "4") + -k + (k * 2) + (k ? 1 : 0); } }
       var r = new R();
       function test() { return [new P("s").x, new Q(4).x, r.text(4), r.sum("s"), r.mixed(), r.mixed("s"), r.mixed(true), r.grow(4), r.both(4), r.both(0)].join(); }`,
      ["P", "Q", "R"],
    ));
});
