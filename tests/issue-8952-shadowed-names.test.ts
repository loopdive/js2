// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8952) A lexical name hides the outer binding of its name wherever its scope is, also for a function inside, and a
// `var` of a parameter's name writes the parameter.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 60_000;
const agrees = (_name: string, source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

describe("#8952 — a name declared again in an inner scope", () => {
  it.each([
    [
      "a closure of each of two blocks",
      `var out = (function () {
  let i = 1; var g, h = function () { return i; };
  { let i = 2; g = function () { return i++; }; g(); }
  return "" + i + g() + g() + h();
})();`,
    ],
    [
      "a block that ends the function",
      `function f(a) { let r; if (a) { let r; if (a > 1) r = 5; return r + 1; } r = 2; [1].forEach(function () { r++; }); return r; }
var out = "" + f(2) + f(0);`,
    ],
    [
      "the head of a for loop, whose closures keep each iteration's binding",
      `var out = (function () {
  const i = 7, fs = []; let s = 0;
  for (let i = 0; i < 3; i++) { s += i; fs.push(() => i); }
  return [i, s, fs[0](), fs[2]()].join();
})();`,
    ],
    [
      "a loop body beside a callback that declares the name too",
      `var out = (function () {
  const v = 1; let r = 0;
  for (const x of [1, 2]) { const v = x * 2; [1].forEach(() => { const v = x * 3; r += v; }); r += v * 100; }
  return String(r + v * 10000);
})();`,
    ],
    [
      "a function expression's own name",
      `var out = (function path(k) { let path = k + 1; return () => path; })(1)() + typeof (function f() { return f; })();`,
    ],
    [
      "try, catch and finally",
      `var out = (function () {
  let i = 1, s = "a", g;
  try { let i = 2; s += i + "é"; throw 3; } catch (e) { let i = e; g = () => i; } finally { let i = 4; s += i; }
  return s + i + g();
})();`,
    ],
    [
      "a script's binding, which a block's closure leaves alone",
      `let n = 1; var g, out; if (n) { let n = 5; g = () => n++; g(); } out = "" + g() + n;`,
    ],
    [
      "a pattern and a class",
      `var out = (function () {
  const a = 1; let r;
  { const { a, b } = { a: 2, b: 3 }; class C { m() { return a + b; } } r = new C().m(); }
  return String(r * 10 + a);
})();`,
    ],
    [
      "a constructor and a method",
      `const v = 1; let r = "";
class A { constructor() { { const v = 2; this.f = () => v; } r += v; } m() { const v = 3; return () => v; } }
const a = new A(); var out = r + a.f() + a.m()();`,
    ],
    [
      "a name read before its declaration",
      `var out = (function () { let i = 1; try { const g = () => i; g(); let i = 2; } catch (e) { return e.name + i; } })();`,
    ],
  ])("%s", agrees, SLOW);
});

describe("#8952 — a `var` of a parameter's name", () => {
  it.each([
    [
      "with a default of its own",
      `function f(o) { var o = o || {}, k = o.k || 7; return k; } var out = [f(), f({ k: 2 })].join();`,
    ],
    [
      "on a path not taken, with a value of another type",
      `function f(x) { if (x > 1) { var x = "abc"; } return typeof x; } var out = f(1) + f(2);`,
    ],
    [
      "that a closure shares",
      `function f(k) { var g = () => k; var k = k + 1; k++; return g(); } var out = String(f(3));`,
    ],
    [
      "in the head of a loop",
      `function f(i) { var s = 0; for (var i = 0; i < 3; i++) s += i; return s * 10 + i; } var out = String(f(9));`,
    ],
    [
      "that a sloppy arguments object maps",
      `function f(x) { var x = 5; return arguments[0]; } function g(x) { "use strict"; var x = 5; return arguments[0]; }
var out = "" + f(1) + g(1);`,
    ],
    [
      "in a catch block, whose parameter it writes",
      `function f(e) { try { throw 1; } catch (e) { var e = 5; var r = e; } return r + "," + e; } var out = f(3);`,
    ],
    ["without a value", `function f(x) { var x; return x; } var out = String(f(4));`],
  ])("%s", agrees, SLOW);
});
