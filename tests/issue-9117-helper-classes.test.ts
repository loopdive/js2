// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #9117: each class that a start-up helper makes has a struct and a typed body of its own, although all of them have one
 * text, and calls through `apply(this, arguments)`, `call` and an object that is there for good are direct.
 */
import { describe, expect, it } from "vitest";
import { classProgram } from "./helpers/class-programs.js";
import { checkStructs } from "./helpers/sealed-claims.js";
import { check, checkCalls, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const CLASS = `var Class = { create: function () { return function () { this.initialize.apply(this, arguments); }; } };`;
const POINT = `${CLASS} var Geo = {}; Geo.P = Class.create(); Geo.P.prototype = {
  initialize: function (x, y) { this.x = x ? x : 0; this.y = y ? y : 0; },
  dot: function (o) { return this.x * o.x + this.y * o.y; },
  add: function (a, b) { return new Geo.P(a.x + b.x, a.y + b.y); },
  toString: function () { return "(" + this.x + "," + this.y + ")"; } };`;
const RAY = `${POINT} Geo.R = Class.create(); Geo.R.prototype = {
  initialize: function (from, to) { this.from = from; this.to = to; },
  at: function (n) { return Geo.P.prototype.add(this.from, this.to).x * n; } };`;
/** The name that the compiler gives a function without one. */
const MADE = "Record<string, any>";

/** The answer is the engine's, and no claim about the program is wrong in a run. */
async function agrees(source: string) {
  const checked = checkStructs(source.replace("function test", "export function test"), "test();");
  expect(checked.wrong).toEqual([]);
  const { answer, sealed } = await run(source);
  expect(answer).toBe(engineAnswerOf(source));
  return { sealed, direct: checked.direct };
}

describe("#9117 classes that a start-up helper makes", { timeout: 120_000 }, () => {
  it("get a struct each, and direct calls", () =>
    checkCalls(
      `${RAY} function test() { var r = new Geo.R(new Geo.P(1, 2), new Geo.P(3.5)), p = r.from;
        return [r.at(2), p.dot(r.to), r.to.y, "" + p, p + p, p instanceof Geo.P, r instanceof Geo.P].join(); }`,
      ["Class.create", "Geo.P.prototype.add", "p.dot", "r.at", "this.initialize.apply"],
    ));

  it("keep arrays of numbers as such, each with what it gets (#9115)", () =>
    check(
      `${CLASS} var A = Class.create(), B = Class.create();
        A.prototype = { initialize: function (n) { this.a = new Array(n); }, put: function (i, v) { return this.a[i] = v; },
          sum: function () { for (var s = 0, i = 0; i < this.a.length; i++) s += this.a[i]; return s; } };
        B.prototype = { initialize: function (of) { this.a = of; }, first: function () { var a = this.a; return a[0]; } };
        function test() { var a = new A(2), b = new B(["x"]), c = new B(a.a);
          return [a.sum(), a.put(0, 1.5), a.put(1, 2), a.put(-1, 7), a.sum(), a.a[-1], b.first(), c.first(), c.a === a.a].join(); }`,
      [MADE, MADE],
    ));

  it("get a struct each where their fields differ in type", () =>
    check(
      `${RAY} var S = Class.create(); S.prototype = { initialize: function (s) { this.x = s; } };
        function test() { return new S("s").x + new Geo.P(1, 2).x + new Geo.R(new Geo.P(4), new Geo.P(5)).from.x; }`,
      [MADE, MADE, MADE],
    ));

  it.each([
    ["more and fewer arguments", "", "[new Geo.P(1, 2, 3).y, new Geo.P(1).y, new Geo.P().x, Geo.P.length]"],
    [
      "arguments that the function names, and others",
      `var A = function (a) { this.init.apply(this, arguments); }; A.prototype.init = function (a, b, c) { this.s = a + b + c; };`,
      "[new A(1, 2, 3).s, new A('a', 'b').s, A.call(new A(0), 1, 2, 3)]",
    ],
    [
      "a parameter that the caller's code changes",
      `var A = function (a) { a = 9; this.init.apply(this, arguments); }; A.prototype.init = function (a) { this.a = a; };`,
      "[new A(1).a, new A().a]",
    ],
    [
      "a parameter that the called code changes",
      `var A = Class.create(); A.prototype.initialize = function (a) { a = a + 1; this.a = a; this.b = arguments[0]; };`,
      "[new A(1).a, new A(1).b]",
    ],
    ["a class without `initialize`", "var A = Class.create();", "caught(function () { return new A(1); })"],
    [
      "an `initialize` that is replaced after an instance",
      `var A = Class.create(); A.prototype.initialize = function (a) { this.a = a; }; var first = new A(1);
       function change() { A.prototype.initialize = function (a) { this.a = -a; }; }`,
      "[first.a, new A(2).a, change(), new A(3).a]",
    ],
    [
      "an `initialize` that throws",
      `var A = Class.create(), left; A.prototype.initialize = function (a) { left = this; this.a = a; if (a > 1) throw "no " + a; this.b = a; };`,
      "[new A(1).b, caught(function () { return new A(2); }), left.a, left.b]",
    ],
    [
      "a class that inherits",
      `var A = Class.create(); A.prototype = Object.create(Geo.P.prototype);
       A.prototype.initialize = function (x, y, z) { Geo.P.prototype.initialize.apply(this, arguments); this.z = z; };`,
      "[new A(1, 2, 3).z, new A(1, 2, 3).dot(new A(4, 5)), new A(1, 2) + '', new A() instanceof Geo.P]",
    ],
    [
      "classes made in a loop",
      `var all = []; for (var i = 0; i < 3; i++) { all[i] = Class.create(); all[i].prototype = { n: i, initialize: function (a) { this.a = a + this.n; } }; }`,
      "[new all[0](1).a, new all[2](1).a, new all[0](1) instanceof all[1]]",
    ],
    [
      "a class called without `new`, and through another",
      `var log = ""; var A = Class.create(); A.prototype.initialize = function (a) { log += a; this.a = a; };`,
      "[A.call({ initialize: function (a) { log += 'own' + a; } }, 1), caught(function () { return A(2); }), new A(3).a, log]",
    ],
    [
      "a constructor that returns another instance",
      `var last = null, A = Class.create(), B = function (a) { if (last && a) return last; last = this; this.a = a; };`,
      "[new B(1).a, new B(2).a, new B(0).a, new B(3).a]",
    ],
    [
      "a holder that is replaced",
      `var H = { f: function (a) { return a; } }; function swap() { H = { f: function (a) { return -a; } }; }`,
      "[H.f(1), swap(), H.f(1)]",
    ],
    [
      "a holder with a getter",
      `var log = "", inner = { f: function (a) { return a; } }, H = { get g() { log += "got"; return inner; } };`,
      "[H.g.f(1), H.g.f.call(null, 2), log]",
    ],
    [
      "text of an instance with `valueOf`, without text, and with text that is no string",
      `function V(a) { this.a = a; } V.prototype.valueOf = function () { return this.a; }; V.prototype.toString = function () { return "V"; };
       function N(a) { this.a = a; } N.prototype.toString = function () { return this.a; };
       function O(a) { this.a = a; } O.prototype.toString = function () { return {}; };`,
      "[new V(1) + 1, new N(2) + 1, 'n' + new N(null), caught(function () { return 'o' + new O(3); }), new V(4) + 's']",
    ],
    [
      "text of an instance whose operand changes it",
      `var p = null;`,
      "[(p = new Geo.P(1, 2)) + (p.x = 7), p + 1, (p.x > 9 ? null : p) + '!']",
    ],
  ])("answers as the engine with %s", (_, declarations, value) =>
    agrees(`${POINT}${declarations} function caught(run) { try { return run(); } catch (e) { return e instanceof TypeError ? "TypeError" : e; } }
      function test() { return String(${value}); }`),
  );

  it("leave a program as it is where the helper has code that the compiler refuses, and never runs", () =>
    agrees(
      `var make = function () { debugger; return function (a) { this.a = a; }; }; function P(a) { this.a = a; } var n = new P(3).a;
       if (n > 5) { const K = make(); n = new K(1).a; } function test() { return n; }`,
    ));

  const MATERIAL = `${CLASS} function mix(to, from) { for (var k in from) to[k] = from[k]; return to; }
    var M = Class.create(); M.prototype = { gloss: 2, initialize: function () {}, getColor: function () { return "none"; } };
    var S = Class.create(); S.prototype = mix(new M(), { initialize: function (c) { this.color = c; this.gloss = 1; },
      getColor: function () { return this.color + this.gloss; } });`;

  it("have structs where their prototype is an instance that a helper extends", () =>
    checkCalls(
      `${MATERIAL} function test() { var s = new S("red"), m = new M(); return [s.getColor(), m.getColor(), m.gloss, s instanceof M].join(); }`,
      // What `for … in` stores is never certain, so S can seem to find the methods of M.
      ["Class.create", "m.getColor", "this.initialize.apply"],
    ));

  /** `see` keeps the method that it finds, and `set` stores another one. */
  const SEE = `var seen = null, n = 0; function B() { this.v = 1; } B.prototype.m = function () { return "first"; };
    function see(c) { seen = c.prototype.m; return c; } function set(c) { c.prototype.m = function () { return "set"; }; return c; }`;

  it.each([
    ["a helper that reads before another one stores", "see(B), set(B);"],
    ["a helper that reads after another one stored", "set(B), see(B);"],
    ["a helper that gets the result of another one", "see(set(B));"],
    ["a store of the statement before the helper's", 'B.prototype.m = function () { return "own"; }, see(B), set(B);'],
    ["a store of the statement after the helper's", 'see(B), (B.prototype.m = function () { return "own"; });'],
    [
      "a helper that calls itself",
      'function again(c) { if (n++ < 1) again(c); seen = c.prototype.m; c.prototype.m = function () { return "again" + n; }; } again(B);',
    ],
    [
      "a prototype whose constructor stores in the parent",
      'function A() { seen = B.prototype.m; B.prototype.m = function () { return "made" + n; }; this.id = n++; } function C() { this.v = 2; } C.prototype = new A(), see(B); C.prototype.m = B.prototype.m; seen = [seen(), new C().id, new C().m()].join; seen = B.prototype.m;',
    ],
  ])("know what start-up code finds with %s", (_, code) =>
    agrees(`${SEE} ${code} function test() { return seen() + " " + new B().m() + n; }`),
  );

  it("compare a value of a proven type with undefined and null", () => {
    const tests = ["v === undefined", "undefined !== v", "void 0 === v", "v == undefined", "v === null", "null != v"];
    const cases =
      "(function () { switch (v) { case undefined: return 'none'; case 3: return 'three'; } return 'other'; })()";
    const list = `[${[...tests, cases].join()}].join()`;
    return checkCalls(
      `function make() { return function (v) { this.v = v; }; } var N = make(), S = make(), B = make();
       N.prototype.of = function (v) { return ${list}; }; N.prototype.own = function () { var v = this.v; return ${list}; };
       S.prototype.of = function (v) { return ${list}; }; B.prototype.of = function (v) { return ${list}; };
       function test() { var n = new N(3), s = new S("s"), b = new B(true);
         return [n.of(3), n.own(), s.of(s.v), b.of(b.v)].join(" "); }`,
      ["b.of", "n.of", "n.own", "s.of"],
    );
  });

  it("start with what the prototype holds, also where the instance changes it", () =>
    agrees(
      `${CLASS} var I = Class.create(); I.prototype = { n: 1, isHit: false, at: null, name: "i", initialize: function (n) { if (n) this.n = n; },
         hit: function (at) { this.isHit = true; this.at = at; this.name += "!"; return this; } };
       function test() { var a = new I(), b = new I(5).hit(a), c = new I();
         return [a.n, b.n, c.n, b.isHit, c.isHit, b.at === a, c.at, a.name, b.name, c.name, I.prototype.n].join(); }`,
    ));

  it("holds in random programs", () => {
    let [structs, calls] = [0, 0];
    for (let seed = 0; seed < 60; seed++) {
      const checked = checkStructs(classProgram(seed), "test();");
      expect(checked.wrong, `seed ${seed}`).toEqual([]);
      structs += checked.structs.length;
      calls += checked.calls;
    }
    expect(structs).toBeGreaterThan(60);
    expect(calls).toBeGreaterThan(200);
  });

  it.each([3, 14, 17, 26])("answers random program %i as the engine", async (seed) => {
    const source = classProgram(seed).replace("export function", "function");
    expect((await run(source)).answer).toBe(engineAnswerOf(source));
  });
});
