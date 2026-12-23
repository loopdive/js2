// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8492 — an object literal of the Prepared path is the dynamic value from where it is made. It used to be an untagged
// reference whose kind only its creating instruction showed, so a `const` or `let` holding one was unusable in a
// closure that captured it (a `var` was the dynamic value already), and so was a literal used in place.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions());

it(
  "is a full value in a closure that captures its const, let or var",
  async () =>
    agrees(`function call(f) { return f("a"); }
function id(o, k) { return o[k]; }
function key() { const p = { a: 1 }; let q = { a: 2 }; var v = { a: 3 };
  return call((x) => p[x]) + "" + call((x) => q[x]) + call((x) => v[x]) + call(function (x) { return p[x]; }); }
function uses() { const p = { a: 1, b: 2 }, t = [];
  t.push(call((x) => id(p, x)), call((x) => p).b, call((x) => x in p), call((x) => typeof p), call((x) => Object.keys(p).join()));
  call((x) => { p[x] = 5; });
  t.push(p.a, call((x) => { var s = ""; for (var k in p) s += k; return s; }), call((x) => call((y) => p[y])));
  return t.join("|"); }
function kinds() { const g = { get a() { return 7; } }, m = { a() { return 8; } }, e = {}, c = call(() => 1) ? { a: 9 } : { a: 0 };
  return call((x) => typeof g + g[x] + m[x]() + e[x] + c[x]); }
function loop() { const fs = []; for (let i = 0; i < 3; i++) { const p = { a: i }; fs.push((k) => p[k]); }
  return fs.map((f) => f("a")).join(); }
var h = { m: function () { const p = { a: 4 }; return call((x) => p[x]); } }, out = "";
{ const p = { a: 6 }; out += call((x) => p[x]); }
out = [out, key(), uses(), kinds(), loop(), h.m()].join("~");`),
  SLOW,
);

it(
  "is a full value in place, and its typed member reads keep their results",
  async () =>
    agrees(`function f(n) { const t = [];
  t.push(typeof {}, ({ m() { return 6; } }).m(), ({ m: function () { return this.k; }, k: 9 }).m(), (n ? { a: 1 } : { a: 2 }).a);
  t.push(\`\${{ toString() { return "t"; } }}\`, { a: 1 } === { a: 1 }, !{}, {} ? 1 : 2, ({ get a() { return true; } }).a);
  let o = { a: 1 }; o = { a: 2 }; t.push(o.a);
  const c = { s: 0.5, b: true }; let sum = 0; for (let i = 0; i < 3; i++) sum += c.s; t.push(sum, c.b, (() => c.s + 1)());
  return t.join("|"); }
var out = f(3);`),
  SLOW,
);

it(
  "converts to a number after both operands are evaluated, the left one first",
  async () =>
    agrees(`function f() { var s = ""; function r() { s += "r"; return 1; }
  const a = { valueOf() { s += "a"; return 3; } } - r(), b = { valueOf() { s += "b"; return 3; } } * { valueOf() { s += "c"; return 2; } };
  const c = { valueOf() { s += "d"; return 3; } } + r(), d = { valueOf() { return 1; } } < 2;
  return [s, a, b, c, d].join(); }
var out = f();`),
  SLOW,
);

it(
  "is a full value in methods, accessors and closures of closures, and as a pattern's source",
  async () =>
    agrees(`var out = "";
(function () {
  const v = {}, w = { a: 1 };
  const t = { m() { return v; }, get g() { return w; }, a() { return w.a; } };
  const nested = () => () => v, list = () => [v], pattern = () => { const { a } = w; return a; };
  out += (t.m() === v) + "" + (t.g === w) + t.a() + (nested()() === v) + (list()[0] === v) + pattern() + (v ? 1 : 2);
})();`),
  SLOW,
);

it(
  "reads what a `with` body or a getter on Object.prototype left in a property",
  async () =>
    agrees(`function inWith() { const o = { x: 1 }; with ({}) { o.x = "s"; } return o.x; }
function deleted() { const o = { x: 1 }; with ({}) { delete o.x; } return o.x; }
// A key the literal lacks: the getter it finds gets the literal as \`this\`.
function inherited() { Object.defineProperty(Object.prototype, "q", { get() { this.x = "s"; return 1; }, configurable: true });
  const o = { x: 1 }, g = { get z() { return this.q; }, x: 1 }; o.q; g.z; delete Object.prototype.q; return o.x + g.x; }
var out = [inWith(), deleted(), inherited()].map(String).join();`),
  SLOW,
);
