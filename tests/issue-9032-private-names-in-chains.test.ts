// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9032 — syntax TypeScript's parser and the language disagree on: a private name in an optional chain is valid, two
// class elements on one line without a `;` are not. And the call of a parenthesized chain, which keeps its `this`.
import { afterEach, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { agreesWithNode, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const PRIVATE_NAMES = `
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
class C {
  #f = "F"; #n = null; static #s = 3;
  #m(a) { return this.#f + a; }
  get #g() { return () => this === undefined ? "u" : this.#f; }
  a(o) { return o?.#f; }
  b(o) { return o?.c.#f; }
  c(o) { return o?.#m(1); }
  d(o) { return o?.#m?.(2); }
  e(o) { return o.#n?.x; }
  f(o) { return o?.#f.length; }
  g(o) { return o?.c?.#g(); }
  h(o) { return (o?.#f).length; }
  i(o) { return [o?.[0].#f, o.p?.#f].join(); }
  j(o) { return typeof o?.#f; }
}
var c = new C(), o = { c: c, 0: c }, out = [];
["a","b","c","d","e","f","g","h","i","j"].forEach(function (k) {
  [c, o, null, undefined, {}, 1].forEach(function (v) { out.push(k + attempt(function () { return c[k](v); })); });
});
out = [out.slice(0, 12).join(), out.slice(12, 24).join(), out.slice(24, 36).join(), out.slice(36,48).join(), out.slice(48).join()];
class D { #m() { return this === d ? "d" : "?"; } p(o) { return (o?.#m)(); } q(o) { return o?.q2?.(1)?.r.#m(); } s(o) { return \`\${o?.#m()}\` + (() => o?.#m())(); } }
var d = new D(), q = { q2: function (n) { return { r: n === 1 && this === q ? d : null }; } };
out.push(attempt(function () { return d.p(d); }), attempt(function () { return d.p(null); }), attempt(function () { return d.q(q); }), attempt(function () { return d.q({}); }), attempt(function () { return d.s(d) + d.s(null); }));
out = out.join("|");`;

const PARENTHESIZED_CHAINS = `
function attempt(f) { try { return String(f()); } catch (e) { return e.name; } }
var order = [];
function arg(x) { order.push(x); return x; }
var a = { _b: { c: 42 }, b: function (x) { return this === undefined ? "none" : this._b && this._b.c; }, k: { m: function () { return this === a.k; } }, f: function () { return function () { "use strict"; return this === undefined; }; } };
var nil = null;
var out = [
  attempt(function () { return [(a?.b)(), (a?.b)?.(), (a.b)?.(), (a?.["b"])(), ((a?.b))(1), (a?.k.m)(), (a?.k?.m)?.()].join(); }),
  attempt(function () { return (nil?.b)(arg("called")); }),
  attempt(function () { return (nil?.b)?.(arg("skipped")); }),
  attempt(function () { return (a?.none)(arg("missing")); }),
  attempt(function () { return (a?.f())() + "," + (a?.f)()() + "," + (a?.b)().toFixed(1) + "," + (a?.k.m)?.().toString(); }),
  attempt(function () { return ((a?.k)?.m)() + "," + (a?.k)?.m() + "," + (a?.k).m(); }),
  attempt(function () { var n = 0; ({ get g() { n++; return a; } }?.g?.b)(); return n; }),
  order.join()
];
out = out.join("|");`;

it.each([
  ["a private name in an optional chain", PRIVATE_NAMES],
  ["the call of a parenthesized optional chain", PARENTHESIZED_CHAINS],
])("%s agrees with node", (_label, program) => agreesWithNode(program, true, runnerOptions()), 60_000);

// TypeScript names most of these in an error that refuses them; for a word it takes for a misspelt keyword it does not.
it.each(["class C { field method(){} }", "var C = class { static field /* */ method }"])("refuses %s", async (source) =>
  expect(await refusal(source, runnerOptions())).toContain("must end with a semicolon"),
);

it("accepts a class field that ends its line, its class or its statement", () =>
  agreesWithNode(
    `class C { a
 b() {} c = 1; d; ; e /*
*/ f = () => {}
 static { } g }
var out = Object.keys(new C()).join();`,
    true,
    runnerOptions(),
  ));

it("keeps the refusal of a private name in a chain on the direct path, which has no lowering for it", async () => {
  const result = await compile("class C { #f = 1; a(o: any) { return o?.#f; } }", { fileName: "t.ts" });
  expect(result.success).toBe(false);
});
