// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8135 — `with` over any dynamic object on the Prepared path: each reference in the body resolves through the object
// Environment Records when it runs (HasProperty innermost first, then the binding past them), for a read, an
// assignment, an update, a call (with the binding object as `this`), `typeof` and `delete`; a `var` in the body is
// hoisted past the records and its initializer stores through them; a closure the body creates keeps the records.
import { describe, it } from "vitest";

import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;

describe("#8135 Prepared object environments", () => {
  it(
    "resolves every reference form through the records, then past them",
    () =>
      agreesWithNode(
        `var out = "";
var outer = "o";
var o = {p: 1, m: function () { return this === o; }};
with (o) {
  out += p + outer + typeof p + typeof m + typeof absent + m() + ",";
  p = "w"; outer = "x"; p += 1; p5 = "g";
  var hoisted = "h";
}
out += o.p + outer + p5 + hoisted + ("hoisted" in o) + ",";
var n = {c: 1};
function k() { return n.c + 1; }
with (n) { c++; ++c; c -= 1; out += k(); }
out += n.c + ",";
var d = {q: 1};
with (d) { out += delete q; }
out += ("q" in d) + ",";
var a = {v: "a"}, b = {v: "b", w: "b"};
with (a) { with (b) { out += v + w; } out += v; }
function f(scope) {
  var x = 0;
  with (scope) { x = 2; }
  return x;
}
var s = {x: 1}, t = {};
out += f(s) + s.x + f(t) + t.x;
function m(scope, q) { with (scope) { q = 3; } return q + arguments[1]; }
out += m({}, 1);`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  it(
    "a closure the body creates resolves its names through the same records",
    () =>
      agreesWithNode(
        `var out = "";
var a = 1;
var o = {a: 2, inner: {a: 3}};
var g, h;
with (o) {
  with (inner) { g = function () { return a; }; }
  h = function (k) { a = a + k; return a; };
}
out += g() + "," + h(10) + "," + o.a + "," + a + ",";
function outerFn() {
  var y = 5, r = {z: 1};
  with (r) { var k = function (n) { z = z + n; return y + z; }; }
  return k(10) + "" + r.z;
}
out += outerFn();`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );

  it(
    "a for or for-in head, its initializer and its update write through the records",
    () =>
      agreesWithNode(
        `var out = "";
var o = {p: 1};
with (o) { for (var p in {a: 1}) ; }
out += o.p + "," + p + ",";
var oi = {i: 5};
with (oi) { for (var i = 0; i < 1; i++) {} }
out += oi.i + "," + i + ",";
var om = {q: 1}; var q = "outer";
with (om) { for (q in {b: 1}) ; }
out += om.q + "," + q + ",";
var on = {n: 2}; var n = 10;
function f() { var t = 0; with (on) { for (var k = 0; k < n; k++) t += n; } return t; }
function g() { var t = 0, k; with (on) { for (k = 0; k < n; k++) t += n; } return t; }
out += f() + "," + g() + ",";
var x = {values: 1, keys: 2};
with (oi) { out += x.values + ({keys: 3}).keys; }`,
        true,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );
});
