// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8159 — on the standalone Prepared path a class's definition evaluates the computed key of each method and accessor,
// in element order, once (ToPropertyKey), before the element's function exists, which SetFunctionName names after
// the key; and a member binds an array rest element in a parameter pattern. A key that reads the class's own binding
// (its TDZ), a key that makes a function, an object rest element and an `extends` clause stay refused at select.
// Each compile takes seconds, so the sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

it.each([
  [
    "computed keys run in element order, each converted once, and name the element's function",
    `var log = "";
function k(v) { log += v; return v; }
var obj = { toString() { log += "T"; return "o"; } };
var s1 = Symbol("d"), s2 = Symbol();
class C {
  [k("a")]() { return 1; }
  static [k("b")]() { return 2; }
  get [k("g")]() { return 3; }
  set [k("g")](v) { log += "S" + v; }
  [obj]() { return 4; }
  [s1]() { return 5; }
  static [s2]() { return 6; }
  [1 + 1]() { return 7; }
  ["constructor"]() { return 8; }
}
var c = new C();
c.g = 9;
var g = Object.getOwnPropertyDescriptor(C.prototype, "g");
var out = log + "|" + c.a() + C.b() + c.g + c.o() + c[s1]() + C[s2]() + c[2]() + "|";
out += c.a.name + "," + C.b.name + "," + g.get.name + "," + g.set.name + "," + c.o.name + "," + c[s1].name + ",<" +
  C[s2].name + ">," + c[2].name;
out += "|" + Object.getOwnPropertyNames(C.prototype).join() + "|" + (C.prototype.constructor === C) + typeof c.constructor;
var d = Object.getOwnPropertyDescriptor(C.prototype, "a");
out += "|" + d.enumerable + d.writable + d.configurable;`,
  ],
  [
    "a class expression's keys; an abrupt key or define ends the definition",
    `var log = "", r1, r2;
try { var P = class { static ["prototype"]() {} }; } catch (e) { r1 = e.constructor.name; }
var bad = { toString() { throw new RangeError("x"); } };
try { var Q = class { m() {} [bad]() {} }; } catch (e) { r2 = e.constructor.name; }
var D = class { [(log += "1", "p")]() { return "p"; } static get [(log += "2", "q")]() { return "q"; } };
var out = r1 + r2 + log + new D().p() + D.q + typeof P + typeof Q;`,
  ],
  [
    "a numeric key is canonicalised, an object key converted once by ToPropertyKey's hint string",
    `var neg = -0, big = 1e21, tiny = 1e-7, n = 0, m = 0;
var o1 = { toString: function () { n++; return "ts"; }, valueOf: function () { return "vo"; } };
var o2 = { valueOf: function () { m++; return 42; }, toString: undefined };
class C { [neg]() {} [big]() {} [tiny]() {} [0x10]() {} [NaN]() {} [o1]() {} [o2]() {} static [-1]() {} }
var names = Object.getOwnPropertyNames(C.prototype);
var out = names.join() + "|" + names.map(function (x) { return C.prototype[x].name; }).join() + "|" +
  Object.getOwnPropertyNames(C).join() + "|" + n + m;`,
  ],
  [
    'a static element keyed "prototype" at run time throws DefinePropertyOrThrow\'s TypeError',
    `var r = [], k = "prototype";
try { var A = class { static get ["prototype"]() { return 1; } }; r.push("noerr"); } catch (e) { r.push(e.constructor.name); }
try { var D = class { static [k]() {} }; r.push("noerr"); } catch (e) { r.push(e.constructor.name); }
try { var F = class { static set [k](v) {} }; r.push("noerr"); } catch (e) { r.push(e.constructor.name); }
var out = r.join() + typeof A + typeof D + typeof F;`,
  ],
  [
    "a member binds an array rest element in a parameter pattern",
    `class C {
  m([a, ...b]) { return a + ":" + b.join(); }
  static s({ p: [...q] }, [, ...[r, s]] = [0, 1, 2]) { return q.length + "," + r + s; }
  set v([...w]) { this.w = w.join("-"); }
}
var c = new C(); c.v = [1, 2, 3];
var out = c.m([1, 2, 3]) + "|" + c.m([]) + "|" + C.s({ p: [4, 5] }) + "|" + c.w + "|" + C.s.length;`,
  ],
])("%s", async (_label, body) => agreesWithNode(body, true, runnerOptions()), SLOW);

it.each([
  ["a key reading the class's binding", "class C { [C]() {} }\nnew C();", "is read before its definition may have run"],
  ["a key making a function", "class C { [(() => 'm')()]() {} }\nnew C();", "has a computed key that makes a function"],
  ["a computed field key", "class C { [Math.random()] = 1; }", "evaluates a computed key"],
  [
    "an object rest element",
    "class C { m([{ ...a }]) { return a; } }\nnew C().m([{}]);",
    "has an object rest element in a parameter pattern",
  ],
  ["an extends clause", "class B {}\nclass C extends B {}\nnew C();", "evaluates its extends clause"],
  [
    "a computed key of a class in an uncalled function",
    "var k = 'm';\nfunction f() { class C { [k]() {} } return C; }",
    "is declared inside a block or function",
  ],
])(
  "refuses %s at select",
  async (_label, source, detail) => expect(await refusal(source, runnerOptions())).toContain(detail),
  SLOW,
);
