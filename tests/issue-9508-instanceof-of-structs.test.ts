// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9508: `x instanceof F` is a test of the struct's class where the facts say that it gives the language's answer. Each
 * program answers as in the JS engine. Beside each `instanceof` stands what is known there: the constructors whose
 * instances pass, and what becomes of any other value: there is `none`, they `fail`, or `maybe` one passes and the
 * prototypes are searched. No entry: nothing is known.
 */
import { describe, expect, it } from "vitest";
import { randomInstanceProgram } from "./helpers/random-instance-program.js";
import { answerAndTextOf, checkInstanceTests, engineAnswerOf, REPORT, run } from "./helpers/sealed-programs.js";

const PAIR = `${REPORT}
function Pair(car, cdr) { this.car = car; this.cdr = cdr; }
function Other(x) { this.x = x; }
var pair = new Pair(1, null), other = new Other(2);
`;
/** Every value of `values` is tested as \`v\`. */
const each = (values: string, target = "Pair"): string =>
  `var values = [${values}];
   function run() { for (var i = 0; i < values.length; i++) { var v = values[i]; t(() => v instanceof ${target}); } }`;
const program = (code: string): string => `${PAIR}${code}
  function test() { run(); return out.join(); }`;

type Row = [name: string, code: string, tests: Record<string, string>];

describe("#9508 instanceof with structs", { timeout: 120_000 }, () => {
  it("is one test in a walk over a list", async () => {
    const source = program(`
      function count(x) { var n = 0; while (x instanceof Pair) { n += x.car instanceof Pair ? 10 : 1; x = x.cdr; } return n; }
      function run() { out.push(count(new Pair(1, new Pair(pair, new Pair("a", new Pair(null, null)))))); }`);
    const { answer, text } = await answerAndTextOf(source, "count");
    expect(answer).toBe(engineAnswerOf(source));
    expect(text).toContain("ref.test");
    expect(text).not.toMatch(/instanceof|prototype|call \$__\w*get/);
  });

  it.each<Row>([
    [
      "primitives, other objects and the prototype itself",
      each(
        "pair, other, null, undefined, 1, 'a', true, 10n, Symbol.iterator, {}, [], [1], id, Pair, /a/, new Date(0), new Map(), new TypeError('a'), new Uint8Array(1), JSON.parse('[1]'), Pair.prototype",
      ),
      { "v instanceof Pair": "Pair,fail" },
    ],
    [
      "values that all pass, or never",
      "function run() { t(() => pair instanceof Pair); t(() => other instanceof Pair); t(() => 5 instanceof Pair); t(() => null instanceof Pair); }",
      {
        "pair instanceof Pair": "Pair,none",
        "other instanceof Pair": "fail",
        "5 instanceof Pair": "fail",
        "null instanceof Pair": "fail",
      },
    ],
    [
      "null and undefined, also in fields",
      `var p = id(true) ? pair : null, q = id(false) ? pair : null;
      function Box() { this.p = null; } var b = new Box(), c = new Box(); c.p = undefined; var d = new Box(); d.p = pair;
      function run() { t(() => p instanceof Pair); t(() => q instanceof Pair); for (var x of [b, c, d]) t(() => x.p instanceof Pair); }`,
      { "p instanceof Pair": "Pair,fail", "q instanceof Pair": "Pair,fail", "x.p instanceof Pair": "Pair,fail" },
    ],
    [
      "built-in prototypes that a function has",
      `function A() {} A.prototype = Array.prototype; function R() {} R.prototype = RangeError.prototype;
      function E() {} E.prototype = Error.prototype; function U() {} U.prototype = Uint8Array.prototype;
      class Mine extends TypeError {} var thrown; try { new Array(-1); } catch (e) { thrown = e; }
      function run() {
        for (var v of [JSON.parse("[1]"), new TypeError("a"), new Mine("a"), thrown, new Uint8Array(1), pair]) {
          t(() => v instanceof A); t(() => v instanceof R); t(() => v instanceof E); t(() => v instanceof U);
        }
        t(() => pair instanceof E);
      }`,
      { "pair instanceof E": "fail" },
    ],
    [
      "a prototype that a built-in one gets",
      `Object.setPrototypeOf(Array.prototype, Pair.prototype); Error.prototype.__proto__ = Other.prototype;
      ${each("pair, JSON.parse('[1]'), new TypeError('a')")}
      var run1 = run; run = function () { run1(); for (var v of values) t(() => v instanceof Other); }`,
      { "v instanceof Pair": "Pair,maybe" },
    ],
    [
      "an operand with effects",
      `function say(x) { out.push("say"); return x; } function run() { t(() => say(pair) instanceof Pair); t(() => say(other) instanceof Pair); }`,
      { "say(pair) instanceof Pair": "Pair,fail", "say(other) instanceof Pair": "Pair,fail" },
    ],
    [
      "this in a constructor that is called without new",
      `function F(a) { if (!(this instanceof F)) return new F(a); this.a = a; }
      function run() { t(() => new F(1).a); t(() => F(2).a); }`,
      { "this instanceof F": "F,fail" },
    ],
    [
      "Object.create(F.prototype)",
      each("pair, Object.create(Pair.prototype), Object.create(Object.create(Pair.prototype)), 1"),
      { "v instanceof Pair": "Pair,maybe" },
    ],
    [
      "Object.setPrototypeOf",
      `var o = {}, p = {}; ${each("pair, o, p")} Object.setPrototypeOf(o, Pair.prototype);`,
      { "v instanceof Pair": "Pair,maybe" },
    ],
    [
      "__proto__",
      `var o = {}, p = {}; ${each("pair, o, p")} o.__proto__ = Pair.prototype;`,
      { "v instanceof Pair": "Pair,maybe" },
    ],
    ["__proto__ in a literal", each("pair, { __proto__: Pair.prototype }, {}"), { "v instanceof Pair": "Pair,maybe" }],
    [
      "an ordinary object above another",
      `var up = {}, o = Object.create(up); ${each("pair, o")} Object.setPrototypeOf(up, Pair.prototype);`,
      { "v instanceof Pair": "Pair,maybe" },
    ],
    [
      "a function above another object",
      `function fn() {} Object.setPrototypeOf(fn, Pair.prototype); ${each("pair, fn, id")}`,
      { "v instanceof Pair": "Pair,maybe" },
    ],
    [
      "a prototype that is replaced first",
      `function F(a) { this.a = a; } var old = Object.create(F.prototype); F.prototype = { up: 1 }; var f = new F(1);
      ${each("f, pair, F.prototype, null", "F")}`,
      { "v instanceof F": "F,fail" },
    ],
    [
      "the first prototype, still in use",
      `function F(a) { this.a = a; } var old = Object.create(F.prototype); F.prototype = { up: 1 }; var f = new F(1);
      ${each("f, old", "F")}`,
      { "v instanceof F": "F,maybe" },
    ],
    [
      "a prototype that is replaced between instances",
      `function F(a) { this.a = a; } var f = new F(1); F.prototype = { up: 1 }; var g = new F(1); ${each("f, g, pair", "F")}`,
      {},
    ],
    [
      "prototypes that change after an instance",
      `var A = function (a) { this.a = a; }, B = function (a) { this.a = a; }, C = function (a) { this.a = a; }, D = function (a) { this.a = a; };
      var a = new A(1), b = new B(1), c = new C(1), d = new D(1);
      function change() { A.prototype = {}; B[id("proto") + "type"] = {}; Object.defineProperty(C, "prototype", { value: {} }); D.prototype = 5; }
      function run() {
        for (var i = 0; i < 2; i++) { t(() => a instanceof A); t(() => b instanceof B); t(() => c instanceof C); t(() => d instanceof D); t(() => 1 instanceof D); change(); }
      }`,
      {},
    ],
    [
      "two constructors with one prototype",
      `function F(a) { this.a = a; } F.prototype = Pair.prototype; var f = new F(1); ${each("f, pair, other")}`,
      { "v instanceof Pair": "F,Pair,fail" },
    ],
    [
      "a prototype that a constructor gets after the instance of another",
      `var shared = {}; function A(a) { this.a = a; } A.prototype = shared; var a = new A(1);
      function F(b) { this.b = b; } function run() { t(() => a instanceof F); F.prototype = shared; t(() => a instanceof F); t(() => new F(1) instanceof F); }`,
      {},
    ],
    [
      "a subclass by new F()",
      `function Sub(a) { this.a = a; } Sub.prototype = new Pair(0, 0); var s = new Sub(1); ${each("s, pair, other, Sub.prototype")}`,
      { "v instanceof Pair": "Pair,Sub,maybe" },
    ],
    [
      "a subclass by Object.create",
      `function Sub(a) { this.a = a; } Sub.prototype = Object.create(Pair.prototype); var s = new Sub(1);
      function run() { for (var v of [s, pair, other]) { t(() => v instanceof Pair); t(() => v instanceof Sub); } }`,
      { "v instanceof Pair": "Pair,Sub,fail", "v instanceof Sub": "Sub,fail" },
    ],
    [
      "a parent that is replaced later",
      `function Sub(a) { this.a = a; } Sub.prototype = Object.create(Pair.prototype); var s = new Sub(1);
      function run() { t(() => s instanceof Pair); Object.setPrototypeOf(Sub.prototype, {}); t(() => s instanceof Pair); t(() => pair instanceof Pair); }`,
      { "pair instanceof Pair": "Pair,none" },
    ],
    [
      "a parent that is given later",
      `function Sub(a) { this.a = a; } var s = new Sub(1);
      function run() { t(() => s instanceof Pair); Sub.prototype.__proto__ = Pair.prototype; t(() => s instanceof Pair); }`,
      {},
    ],
    [
      "classes",
      `class A { constructor(a) { this.a = a; } } class B extends A { constructor(a) { super(a); this.b = 1; } }
      function run() { for (var v of [new A(1), new B(2), pair, null]) { t(() => v instanceof A); t(() => v instanceof B); } }`,
      { "v instanceof A": "A,B,fail", "v instanceof B": "B,fail" },
    ],
    [
      "Symbol.hasInstance of functions, classes and what is above them",
      `class A { constructor(a) { this.a = a; } static [Symbol.hasInstance](x) { return x === pair; } }
      class B extends A { constructor(b) { super(1); this.b = b; } }
      Object.defineProperty(Pair, Symbol.hasInstance, { value: function (x) { return x === 1; } });
      Object.setPrototypeOf(Other, { [Symbol.hasInstance]: function (x) { return x === other; } });
      Object.defineProperty(Error, Symbol.hasInstance, { value: () => true });
      class E extends RangeError {}
      function run() { for (var v of [pair, other, new A(1), new B(1), 1]) { t(() => v instanceof A); t(() => v instanceof B); t(() => v instanceof Pair); t(() => v instanceof Other); t(() => v instanceof E); } }`,
      {},
    ],
    [
      "a failing store of Symbol.hasInstance",
      `Pair[Symbol.hasInstance] = function () { return true; }; Function.prototype[Symbol.hasInstance] = 5; ${each("pair, other, 1")}`,
      {},
    ],
    ["bound functions", `var Bound = Pair.bind(null); ${each("pair, other, 1", "Bound")}`, {}],
    [
      "what is not callable or not there yet",
      `var late, F = id(1) ? undefined : Pair; function run() { t(() => pair instanceof late); t(() => pair instanceof F); t(() => pair instanceof {}); t(() => 1 instanceof null); t(() => pair instanceof (() => 1)); }`,
      {},
    ],
    [
      "a function that a var gets later",
      `function run() { t(() => pair instanceof Late); Late = function (a) { this.a = a; }; t(() => pair instanceof Late); t(() => new Late(1) instanceof Late); } var Late;`,
      {},
    ],
    [
      "a let that is not there yet",
      `t(() => pair instanceof Late); let Late = class { constructor(a) { this.a = a; } }; function run() { t(() => pair instanceof Late); t(() => new Late(1) instanceof Late); }`,
      { "pair instanceof Late": "fail", "new Late(1) instanceof Late": "Late,none" },
    ],
    [
      "the order of the operands",
      `function left() { out.push("left"); return pair; } function right() { out.push("right"); return Pair; } function no() { out.push("no"); return 1; }
      function run() { t(() => left() instanceof right()); t(() => left() instanceof no()); }`,
      { "left() instanceof right()": "Pair,none" },
    ],
    ["one of two functions", `var F = id(true) ? Pair : Other; ${each("pair, other", "F")}`, {}],
    [
      "built-in functions",
      `function run() { t(() => pair instanceof Object); t(() => pair instanceof Function); t(() => Pair instanceof Function); t(() => [] instanceof Array); }`,
      {},
    ],
    [
      "a subclass of a built-in",
      `class List extends Array {} var l = new List(); l.push(1); ${each("pair, l, l.map(id), l.slice(), [1], List.from([1]), List.of(2)", "List")}`,
      {},
    ],
    [
      "Reflect.construct",
      `function run() { t(() => Reflect.construct(Other, [1], Pair) instanceof Pair); t(() => Reflect.construct(Other, [1], Pair) instanceof Other); t(() => pair instanceof Pair); }`,
      {},
    ],
    [
      "Array.from and Array.of on a constructor",
      `${each("pair, other, Array.from.call(Other, [1]), Array.of.call(Other, 1)", "Other")}`,
      {},
    ],
    [
      "Symbol.species",
      `function List(n) { this.n = n; } var a = [1, 2]; a.constructor = { [Symbol.species]: List }; var l = a.map(id); ${each("l, new List(1), a, pair", "List")}`,
      {},
    ],
    [
      "a proxy",
      `var p = new Proxy(new Pair(1, 2), {}), q = new Proxy({}, { getPrototypeOf() { return Pair.prototype; } }); ${each("pair, p, q, other")}`,
      {},
    ],
    [
      "functions of a helper",
      `function make() { return function (a) { this.a = a; }; } var A = make(), B = make(); var a = new A(1), b = new B(2);
      function run() { for (var v of [a, b, pair]) { t(() => v instanceof A); t(() => v instanceof B); } }`,
      { "v instanceof A": "Record<string, any>,fail", "v instanceof B": "Record<string, any>,fail" },
    ],
    [
      "a constructor in a function that runs twice",
      `function make(x) { function F(a) { this.a = a; } var f = new F(1); return [f instanceof F, x instanceof F, f]; }
      function run() { var a = make(null), b = make(a[2]); out.push(a[0], a[1], b[0], b[1]); }`,
      {},
    ],
    [
      "values from outside",
      `var given = JSON.parse('{"a": {"b": 1}}'); ${each("pair, given, given.a")}`,
      { "v instanceof Pair": "Pair,fail" },
    ],
    [
      "a function that code outside gets",
      `JSON.parse("{}", function () { return Object.create(Pair.prototype); }); ${each("pair, other")}`,
      {},
    ],
    [
      "conditions",
      `function kind(x) { return x instanceof Pair && x.car === 1 ? "one" : !(x instanceof Pair) || x instanceof Other ? "no" : "pair"; }
      function run() { t(() => kind(pair) + kind(other) + kind(new Pair(2, 3)) + kind(4)); }`,
      { "x instanceof Pair": "Pair,fail", "x instanceof Other": "Other,fail" },
    ],
    [
      "the answer as a value",
      `function run() { for (var x of [pair, 1]) { var b = x instanceof Pair; out.push(typeof b, b, String(b), b + 1, [b].join()); } }`,
      { "x instanceof Pair": "Pair,fail" },
    ],
  ])("%s", (_, code, tests) => checkInstanceTests(program(code), tests));

  it.each([1, 2])("answers a random program as the engine does, %i", async (seed) => {
    const source = randomInstanceProgram(seed);
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });
});
