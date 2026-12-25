// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9151: programs whose arrays hold instances answer as they do in the JS engine. */
import { describe, expect, it } from "vitest";
import { checkArrays } from "./helpers/array-claims.js";
import { engineAnswerOf, run } from "./helpers/sealed-programs.js";

const CLASSES = `
function show(x) { return x === undefined ? "undefined" : x === null ? "null" : x.name(); }
function thrown(f) { try { return f(); } catch (e) { return e instanceof TypeError ? "TypeError" : e instanceof RangeError ? "RangeError" : "other"; } }
function P(n) { this.n = n; }
P.prototype.name = function () { return "P" + this.n; };
function Q(n) { this.q = "q"; this.n = n; }
Q.prototype.name = function () { return "Q" + this.n; };
function L() { this.e = new Array(); this.none = null; }
L.prototype.add = function (x) { return this.e.push(x); };
L.prototype.at = function (i) { return this.e[i]; };
L.prototype.put = function (i, x) { this.e[i] = x; };
L.prototype.size = function () { return this.e.length; };
L.prototype.drop = function () { return this.e.pop(); };
L.prototype.cut = function (n) { return this.e.length = n; };
L.prototype.all = function () { var s = this.size() + ":"; for (var i = 0; i < this.size(); i++) s += show(this.at(i)) + ","; return s; };
`;

const same = async (body: string): Promise<void> => {
  const source = `${CLASSES} function test() { var l = new L(), log = []; ${body} return log.join(" "); }`;
  const { makers, wrong } = checkArrays(`${source}\ntest();`);
  expect(wrong).toEqual([]);
  expect(makers).toContain("new Array()");
  const { answer, sealed } = await run(source);
  expect(answer).toBe(engineAnswerOf(source));
  expect(sealed).toContain("L");
};

describe("#9151 arrays of instances as Wasm arrays", { timeout: 240_000 }, () => {
  it("appends and takes away", () =>
    same(`for (var i = 0; i < 20; i++) log.push(l.add(i % 3 ? new P(i) : new Q(i)));
      log.push(l.all());
      while (l.size() > 0) { var x = l.drop(); log.push(show(x), x.n); }
      log.push(show(l.drop()), l.size(), l.add(new P(1)), l.all());`));

  it("tells null, undefined and holes apart from instances", () =>
    same(`l.add(null); l.add(undefined); l.add(new P(1)); l.put(6, new Q(2)); log.push(l.all());
      log.push(l.at(0) === null, l.at(1) === undefined, l.at(4) === undefined, l.at(0) == l.at(1), l.at(0) === l.at(1), typeof l.at(0), typeof l.at(1), typeof l.at(2));
      l.put(2, null); l.put(6, undefined); log.push(l.all(), show(l.drop()), l.size());`));

  it("keeps the identity of what it holds", () =>
    same(`var p = new P(1), q = new Q(2); l.add(p); l.add(q); l.at(0).n = 7;
      log.push(l.at(0) === p, l.at(1) === q, l.at(0) === l.at(1), p.n, l.drop() === q, l.e === l.e, l.drop() === p);`));

  it("writes the length", () =>
    same(`for (var i = 0; i < 9; i++) l.add(new P(i));
      log.push(l.cut(4), l.all(), l.cut(7), l.all(), l.cut(0), l.all(), l.add(new Q(1)), l.all());
      log.push(thrown(function () { return l.cut(-1); }), thrown(function () { return l.cut(1.5); }), thrown(function () { return l.cut(4294967296); }), l.size());
      l.e.length++; log.push(l.size()); l.e.length -= 1; log.push(l.size(), l.all());`));

  it("holds keys that are no dense index", () =>
    same(`var p = new P(1), q = new Q(2);
      l.put(-1, p); l.put(0.5, q); l.put(NaN, null); l.put(undefined, p); l.put(4000000000, q);
      log.push(show(l.at(-1)), show(l.at(0.5)), show(l.at(NaN)), show(l.at(undefined)), show(l.at(4000000000)), show(l.at(3)), l.size());
      log.push(l.add(p), show(l.at(4000000001)), show(l.drop()), show(l.drop()), l.size());
      l.cut(2); l.add(q); log.push(l.all(), show(l.at(-1)));
      l.cut(4294967295); log.push(thrown(function () { return l.add(p); }), l.size(), show(l.at(4294967295)));`));

  it("reads nothing under null", () =>
    same(
      `l.add(new P(1)); l.put(NaN, new P(2)); l.put(undefined, new P(3)); log.push(show(l.at(l.none))); l.none = 0; log.push(show(l.at(l.none)));`,
    ));

  it("evaluates the receiver, the elements and then appends", () =>
    same(`function f(x) { log.push("f" + x); return new P(x); }
      log.push(l.e.push(f(1), f(l.add(f(2))), f(3)), l.all(), l.e.push(), l.size());
      log.push(thrown(function () { return l.add(l.at(99).name()); }), l.size());`));

  it("throws where there is no array", () =>
    same(`function M() { this.a = null; } M.prototype.fill = function () { this.a = [new P(1)]; };
      var m = new M(), n = 0;
      log.push(thrown(function () { return m.a.push(new P(n++)); }), thrown(function () { return m.a.pop(); }), thrown(function () { return m.a.length; }), thrown(function () { return m.a[0]; }), thrown(function () { m.a.length = n++; }), n);
      m.fill(); log.push(m.a.push(new P(2)), m.a.pop().n, m.a.length);`));

  it("nests", () =>
    same(`function R(n) { this.rows = [[new P(n)], [], [new Q(n), new P(n + 1)]]; }
      var r = new R(4); r.rows[1].push(r.rows[2].pop()); r.rows.push([r.rows[0][0]]);
      for (var i = 0; i < r.rows.length; i++) for (var j = 0; j < r.rows[i].length; j++) log.push(i, j, show(r.rows[i][j]));
      log.push(r.rows[3][0] === r.rows[0][0], r.rows[1].length);`));

  it("holds other values as well", () =>
    same(`function V() { this.v = [1, "a", null, true, , undefined, -0, NaN]; }
      V.prototype.get = function (i) { return this.v[i]; };
      var v = new V(); v.v.push("b", 2.5, false, new P(3));
      for (var i = 0; i < v.v.length + 1; i++) { var x = v.get(i); log.push(typeof x, x === 0 ? 1 / x : typeof x === "object" && x ? x.n : String(x)); }`));

  it("shrinks and grows arrays of numbers", () =>
    same(`function N() { this.a = [1, 2, 3]; }
      var n = new N(); log.push(n.a.push(4.5, -0), 1 / n.a.pop(), n.a.pop(), n.a.length, n.a.length = 1, n.a[1], n.a.pop(), n.a.pop(), n.a.pop(), n.a.length);
      n.a[-1] = 5; log.push(n.a.push(6), n.a[0], n.a[-1], n.a.pop(), n.a.pop(), n.a.length); n.a.length = 3; log.push(n.a[2], n.a.push(7), n.a[3]);`));

  it("belongs to each instance that a helper's constructor makes", () =>
    same(`var Class = { create: function () { return function () { this.initialize.apply(this, arguments); }; } };
      var S = Class.create(), T = Class.create();
      S.prototype = { initialize: function (x) { this.items = [x]; }, add: function (x) { this.items.push(x); return this.items.length; } };
      T.prototype = { initialize: function (n) { this.items = [n]; }, add: function (n) { this.items.push(n); return this.items[this.items.length - 1]; } };
      var s = new S(new P(1)), t = new T(3); log.push(s.add(new Q(2)), t.add(4), s.items[1].n, t.items.pop() + t.items[0]);`));
});
