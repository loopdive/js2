// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9151: a field, a parameter or a result that is a number or null answers as in the JS engine. */
import { describe, it } from "vitest";
import { check } from "./helpers/sealed-programs.js";

const PROGRAM = `
function N(x) { this.x = x; this.i = null; this.a = [1, 2, 3]; this.o = [new M(5)]; }
function M(k) { this.k = k; this.z = null; }
N.prototype.get = function () { return this.x; }; N.prototype.set = function (v) { var old = this.x; this.x = v; return old; };
N.prototype.same = function (o) { return this.x === o.x; };
function s(v) { return typeof v + String(v) + (v === 0 ? 1 / v : ""); }
function two(b) { return b ? 0.5 : null; }
function test() { var n = new N(null), m = new N(3), r = [];
  var vs = [null, 1, -0, NaN, 2.5, 0];
  for (var j = 0; j < vs.length; j++) { var v = two(0); if (j == 1) v = 1; if (j == 2) v = -0; if (j == 3) v = NaN; if (j == 4) v = 2.5; if (j == 5) v = 0;
    r.push(s(n.set(v)), s(n.x), n.x == null, n.x != null, n.x === null, n.x == undefined, n.x === undefined, n.x ? 1 : 0, !n.x, +n.x, n.x + 1, n.x * 2, n.x + "", n.x < 1, n.x == 0, n.x === 0, n.x || 7, n.x && 8, n.x ?? 9, n.same(m), n.same(n), n.x | 0, -n.x, Math.max(n.x, -5), n.x !== m.x, isNaN(n.x));
    n.i = n.x; r.push(s(n.a[n.i]), s(n.i), n.get() === n.i); m.x = n.x; r.push(s(m.x)); var c = n.x; c++; r.push(c); n.x += 1; r.push(s(n.x)); n.x = null; n.x++; r.push(n.x); var arr = [m.x]; r.push(s(arr[0]), JSON.stringify({ a: m.x }), \`\${m.x}\`, m.x instanceof N, "k" in n.o[0]); }
  switch (n.set(null)) { case null: r.push("sw"); } switch (n.x) { case 0: r.push("zero"); break; case null: r.push("null"); }
  try { n.x.foo; } catch (e) { r.push(e instanceof TypeError); } (function () { m.x = null; })(); r.push(s(m.x)); return r.join(); }
`;

describe("#9151 numbers that can be null", { timeout: 240_000 }, () => {
  it("answer every operator, and stay null in fields, arguments and results", () => check(PROGRAM, ["N"]));

  it("are told from undefined where the results of two methods differ in that", () =>
    check(
      `function A(n) { this.n = null; if (n) this.n = n; } A.prototype.get = function () { return this.n; };
      function B(n) { this.n = n || undefined; } B.prototype.get = function () { return this.n; };
      function read(o) { return o.get(); }
      function test() { var r = [], all = [new A(0), new A(1.5), new B(0), new B(2.5)];
        for (var i = 0; i < 4; i++) { var v = read(all[i]); r.push(typeof v, String(v), v == null, v === null, v + 1); } return r.join(); }`,
      ["A", "B"],
    ));
});
