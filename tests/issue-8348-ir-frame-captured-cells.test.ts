// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8348 — a captured binding's cell and a closure in a generator body on the Prepared path. The native frame holds
// scalars only, so the body keeps such a reference as its externref view and each helper that reads it derives the
// reference again (`coerce.from_externref`): the cell is the one the enclosing function, the other instances and the
// inner closures share. A capture no capture field can carry (a per-iteration `let`) refuses by name.
import { describe, expect, it } from "vitest";

import { abortBodies, agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 240_000;
const all = `function all(it) { var s = ""; for (var v of it) s += v + ","; return s; }
`;

describe("#8348 captured cells in a generator's frame on the Prepared path", () => {
  it(
    "a captured variable or parameter is the enclosing function's cell: read, written, shared by two instances",
    async () =>
      agreesWithNode(
        `function ro(n) { var k = "k"; return function* () { yield n; yield k + n; }; }
var a = ro(5)(); var out = a.next().value + "," + a.next().value + "," + a.next().done + "|";
function rw() {
  var n = 1;
  var g = function* () { yield n; n = n + 10; yield n; n = n + 10; };
  return { g: g, get: function () { return n; }, set: function (v) { n = v; } };
}
var o = rw(); var b = o.g(); out += b.next().value + ","; o.set(3);
out += b.next().value + "," + o.get() + ","; b.next(); out += o.get() + "|";
var o2 = rw(); var p = o2.g(), q = o2.g();
out += p.next().value + "," + p.next().value + "," + q.next().value + "," + q.next().value + "," + o2.get() + "|";
function params(x, y) { return function* (z) { yield x + y + z; x = x + 1; yield x + y + z; }; }
var c = params(1, 2)(3); out += c.next().value + "," + c.next().value;`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a capture around a yield in try, catch and finally, and through yield*",
    async () =>
      agreesWithNode(
        `${all}function fin() {
  var log = "";
  var g = function* () { try { log += "a"; yield 1; log += "b"; } finally { log += "f"; } yield 2; };
  return { g: g, log: function () { return log; } };
}
var f1 = fin(); var d = f1.g(); d.next(); var out = f1.log() + ","; d.next(); out += f1.log() + ",";
var f2 = fin(); var e = f2.g(); e.next(); e.return(9); out += f2.log() + "|";
var thrower = function* () {
  var n = 0; var inc = function () { n++; };
  try { inc(); yield n; throw new Error("x"); } catch (err) { inc(); yield n; } finally { inc(); }
  yield n;
};
out += all(thrower()) + "|";
var deleg = function* () { var n = 1; var inner = function* () { yield n; n = 5; yield n; }; yield* inner(); yield n; };
out += all(deleg());`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a body's own cells and closures live across its yields: inner closures, hoisted functions, loops, methods",
    async () =>
      agreesWithNode(
        `${all}var inner = function* (a) {
  var f = function () { return a; };
  yield f(); a = a + 1; yield f(); yield h();
  function h() { return a * 2; }
};
var out = all(inner(4)) + "|";
function nest(n) {
  return function* () {
    var m = n * 2; var mk = function () { return function () { return n + m; }; };
    yield mk()(); m = 0; yield mk()();
  };
}
out += all(nest(3)()) + "|";
var fs = [];
var loop = function* () { for (var i = 0; i < 3; i++) { fs.push(function () { return i; }); yield i; } };
out += all(loop()) + fs[0]() + fs.length + "|";
var cond = function* (c) {
  var n = 1;
  if (c) { var f = function () { n = n + 1; return n; }; yield f(); yield f(); } else { yield n; }
  yield n;
};
out += all(cond(true)) + ";" + all(cond(false)) + "|";
var o = { *m(a) { var self = this; var f = () => a + self.k; yield f(); a = 10; yield f(); }, k: 1 };
out += all(o.m(1));`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a closure, over a captured cell or none, is yielded and returned as the function value it is; class methods",
    async () =>
      agreesWithNode(
        `var g = function* () {
  var n = 1; var f = function () { return n; };
  yield f; n = 2; var r = yield (function () { return n + 1; }); yield r; return f;
};
var it = g(), h = it.next().value, a = h(), k = it.next().value;
var out = [typeof h, a, h(), k(), it.next(h).value === h, it.next().value === h].join();
var esc = function* () { var m = 1; var q = function () { return m++; }; yield q; yield 2; };
function never() { return esc(); }
var plain = function* () { var q = function () { return 7; }; yield q; yield 2; };
var e = esc(), eq = e.next().value;
out += "|" + [eq(), eq(), e.next().value, plain().next().value()].join();
class C {
  *m(a) { var f = function () { return a; }; yield f(); }
  static *s(a) { var f = function () { return a + 1; }; yield f(); a = 5; yield f(); }
}
var s = C.s(1);
out += "|" + [new C().m(3).next().value, s.next().value, s.next().value].join();`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );

  it(
    "a per-iteration let captured in a generator body refuses by name: the generator's call is the abort",
    async () => {
      const program = `var fs = [];
var g = function* () { for (let i = 0; i < 3; i++) { fs.push(function () { return i; }); yield i; } };
var out = typeof g;`;
      await agreesWithNode(program, true, runnerOptions());
      expect(await abortBodies(program, runnerOptions())).toEqual([
        expect.stringMatching(
          /^(<module-init>__closure_\d+): ir\/from-ast: closure inside \1__generator captures non-local binding "i": a slot or nested function has no capture field$/,
        ),
      ]);
    },
    SLOW,
  );
});
