// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction } from "./helpers/wat-functions.js";

const SLOW = 300_000;
const HEAD = `var out = "";
function put(v) { out += String(v) + ";"; }
function held(f) { return f; }
function count() { return arguments.length + ":" + arguments[arguments.length - 1]; }
function rest(a) { var r = []; for (var i = 1; i < arguments.length; i++) r.push(arguments[i]); return a + r.join("|"); }
function spread(a, ...more) { return a + more.join("|") + arguments.length; }
`;
const ROWS: readonly (readonly [string, string])[] = [
  [
    "a function reads its arguments and calls others that read theirs",
    `function outer(x) { var s = count(x, 2, 3) + rest(x) + rest(x, 4, 5, 6) + spread(x, count(1, 2), rest(7, 8)); return s + arguments.length + arguments[0]; }
put(outer()); put(outer(1)); put(outer(1, 2, 3)); var o = { outer: outer, n: function () { return outer.apply(this, arguments); } }; put(o.outer(4, 5)); put(o.n(6, 7, 8)); put(outer.call(null, 9));
put(count(count(1, 2), count(), count(3)));`,
  ],
  [
    "a throw leaves the arguments of the callers alone",
    `function thrower() { if (arguments.length > 1) throw arguments.length; return count(); }
var o = { t: function () { try { return thrower(1, 2); } catch (e) { return "c" + e + arguments.length + count(1) + arguments[1]; } finally { put(arguments.length); put(rest(1, 2, 3)); } } };
put(o.t()); put(o.t(1, 2, 3)); put([1, 2].map(function () { return arguments.length + o.t(5); })); put(thrower());`,
  ],
  [
    "functions held in variables, methods, constructors, getters and callbacks",
    `var f = held(count), g = held(rest), h = held(spread), plain = held(function (a, b) { return a + "," + b; });
put(f(1, 2)); put(g(1, 2, 3)); put(h(1, 2, 3)); put(plain(1)); put(plain(1, 2, 3)); put(f());
function K() { this.n = arguments.length; this.c = count(1, 2, 3, 4); } var held2 = held(K); put(new K(1, 2).n); put(new held2(1).c + new held2(1, 2, 3).n);
var o = { get x() { return count(1) + arguments.length; }, set x(v) { put(count(v, v) + arguments.length); }, m(a = count(1, 2)) { return a + arguments.length; } };
put(o.x); o.x = 4; put(o.m()); put(o.m(undefined, 2));
put([3, 1, 2].sort(function () { return arguments.length === 2 && count(1) ? arguments[0] - arguments[1] : 0; })); put("ab".replace(/b/, function () { return arguments.length + count(1, 2); }));
put(["1", "2"].map(function (v) { return count(v, 2) + arguments.length; })); put([1, 2, 3].reduce(rest));`,
  ],
  [
    "recursion, generators, async order and inner functions",
    `function depth(n) { return n ? depth(n - 1, n) + arguments.length : count(n, n, n); } put(depth(3)); put(depth(2, 1, 1));
function* gen() { yield arguments.length; yield count(1, 2); yield arguments[1]; } put([...gen(1, 2, 3)]);
function make() { var n = arguments.length; return function () { return n + ":" + arguments.length + count(...arguments); }; } put(make(1, 2)(3)); put(make()(1, 2, 3));
var bound = count.bind(null, 1, 2); put(bound(3)); put(Reflect.apply(count, null, [1, 2, 3])); put(count(...[1, 2], 3, ...[]));
class A { constructor(...a) { this.k = a.length + count(...a); } } class B extends A { constructor() { super(...arguments, 1); } } class C extends A {} put(new B(1, 2).k); put(new C(5).k);`,
  ],
  [
    "a small function whose body stands in place of its call",
    `function same(o) { return o; } function all(x) { return same(arguments); } function last(x) { return arguments[1]; }
var a = all(1, 2); put(a.length + "," + a[1]); var b = all(), c = all(3, 4, 5); put(b.length + "," + c.length + c[2]); put(last(6, 7)); put(last(8));`,
  ],
];
describe("published arguments", () => {
  it.each(ROWS)("%s", async (_, source) => agreesWithNode(HEAD + source, false, runnerOptions(), freshRealmOut), SLOW);
  it(
    "gives the count to the functions as an operand, also where one makes several such calls",
    async () => {
      const source = `${HEAD}function long(a) { var s = ""; for (var i = 0; i < 20; i++) { s += arguments[i % 3]; if (s.length > 30) s = s.slice(1) + a; } return s + arguments.length; }
put(long(1, 2)); put(long(3)); put(long(1, 2, 3, 4)); (function () { put(long(5) + arguments.length + long(6, 7)); })(8, 9);`;
      await agreesWithNode(source, false, runnerOptions(), freshRealmOut);
      const { wat } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
      expect(watFunction(wat!, "__closure_arguments_length")).toMatch(/^\s*\(func \S+ \(param i32 eqref\)/);
    },
    SLOW,
  );
});
