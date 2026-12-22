// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8383 — on the Prepared path a rest parameter binds a new Array of the arguments from its index on (§10.2.11 step
// 26): on function expressions, arrows, object-literal methods, function declarations and class members. The
// function's `length` stops at it, and a call reaches it directly, through the dispatcher, through `apply`, `bind`,
// `new` and a built-in's callback. Each compile takes seconds, so sub-checks are batched.
import { afterEach, expect, it, vi } from "vitest";
import { abortBodies, agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 300_000;
const agrees = (source: string) => agreesWithNode(source, true, runnerOptions());

it(
  "function expressions, arrows and object-literal methods bind the rest Array and stop `length` at it",
  async () =>
    agrees(`
var f = function (...r) { return Array.isArray(r) + ":" + r.length; };
var g = (a, b = 5, ...r) => a + b + r.length;
var o = {
  m(a, ...rest) { return (this === o) + ":" + rest.join(); },
  n(...[x, y = 9]) { return x + y; },
  p(...{ length }) { return length; },
};
var out = [f(), f(1), f(1, 2, 3), f.length, g(1), g(1, 2), g(1, 2, 3, 4), g.length,
  o.m(1), o.m(1, 2, 3), o.m.length, o.n(3), o.n(3, 4, 5), o.p(1, 2, 3)].join("|");`),
  SLOW,
);

it(
  "function declarations take the rest Array from a direct call of any arity, `apply`, `bind` and `new`",
  async () =>
    agrees(`
function h(a, ...rest) { return rest.length + ":" + rest.join(); }
function K(a, ...r) { this.n = r.length; }
function wrap() { function decl(a, ...r) { return r.length; } return decl(1, 2, 3) + decl(1); }
function local() {
  var inner = function (...r) { return r.length; };
  var arrow = (...r) => r.length;
  return inner(1, 2, 3) * 10 + arrow(1, 2);
}
var bound = function (...r) { return r.join(); }.bind(null, 1, 2);
var out = [h(1, 2, 3), h(1, 2), h(1), h(), h.length, h.apply(null, [1, 2, 3, 4]), new K(1, 2, 3).n, wrap(), local(),
  bound(3), [1, 2].map((...r) => r.length).join()].join("|");`),
  SLOW,
);

it(
  "the rest Array is fresh, ordinary and writable, and is taken before a nested call replaces the entry",
  async () =>
    agrees(`
function h(...r) { return r.length; }
function nested(a, ...r) { var k = h(9, 9, 9, 9); return r.length + ":" + k; }
function dflt(a = h(1, 2, 3, 4), ...r) { return a + ":" + r.length; }
function writes(...r) { r = 5; return r; }
function fresh(...r) { return r; }
function captured(...r) { return function () { return r.length; }; }
function* gen(...r) { yield r.length; }
var x = fresh(1, 2); x.push(3);
var d = Object.getOwnPropertyDescriptor(fresh(7), "0");
var out = [nested(1, 2, 3), dflt(undefined, 1, 2), writes(1), fresh(1) !== fresh(1), x.length,
  d.value, d.writable, d.enumerable, d.configurable, Object.getPrototypeOf(x) === Array.prototype,
  captured(1, 2)(), gen(1, 2).next().value].join("|");`),
  SLOW,
);

it(
  "class constructors, methods and static methods bind the rest Array",
  async () =>
    agrees(`
class C {
  constructor(a, ...r) { this.r = r; }
  get len() { return this.r.length; }
  m(a, ...rest) { return rest.length; }
  static s(...rest) { return rest.join(); }
}
var out = [new C(1, 2, 3).len, new C().len, new C(1).m(1, 2, 3), C.s(1, 2), C.s.length, C.length,
  C.prototype.m.length].join("|");`),
  SLOW,
);

it(
  "`arguments` keeps its length beside a rest parameter, and a `var` of its name leaves the rest Array alone",
  async () =>
    agrees(`
function counted(a, ...r) { return arguments.length + ":" + r.length; }
function declared(...r) { var arguments; return r.length; }
function initialized(...r) { var arguments = 3; return r.length; }
function outer(...r) { var f = function (a) { arguments = r; return arguments.length; }; return f(1); }
var out = [counted(1, 2, 3), declared(1, 2), initialized(1), outer(1, 2, 3)].join("|");`),
  SLOW,
);

it(
  "any other use of `arguments` beside a rest parameter is a run-time abort of that function",
  async () => {
    const aborts = await abortBodies(
      `
function element(a, ...r) { return arguments[1]; }
function escapes(...r) { return arguments; }
function rebound(a, ...r) { arguments = r; return arguments.length; }
element(1, 2); escapes(1); rebound(1);`,
      runnerOptions(),
    );
    const reason = (name: string) => `${name}: ir/from-ast: arguments object beyond arguments.length (${name})`;
    expect(aborts).toEqual(["element", "escapes", "rebound"].map(reason));
  },
  SLOW,
);

it.each(["class C { set v(...r) {} }", "class C { static set v(...[a]) {} }", "var o = { set v(...r) {} };"])(
  "a setter takes no rest parameter: %s",
  async (source) =>
    expect(await refusal(source, runnerOptions())).toBe("Setter must have exactly one formal parameter"),
  SLOW,
);
