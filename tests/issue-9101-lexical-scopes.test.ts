// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9101 — lexical scopes on the Prepared path: closures made in the head of a `for` loop, names that a block or a
// `switch` body declares again, and a sloppy `let` that a line break ends.
import { describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { insertLetSemicolons, maskLetStatements } from "../src/compiler/let-statements.js";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const SLOW = 180_000;
const agrees = (_name: string, source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

describe("#9101 — closures made in the head of a for loop", () => {
  it.each([
    [
      "a closure of the condition",
      `let a = [];
for (let i = 0; a.push(function () { return i; }), i < 5; ++i) { }
var out = a.map(f => f()).join();`,
    ],
    [
      "a closure of the initializer and one of the update, with continue and a write in the body",
      `var out = (function () { let a = [], b = []; for (let i = 0, f = function () { return i; }; i < 3; a.push(() => i), ++i) { b.push(f, () => i++); if (i == 1) continue; i += 0; }
 return a.concat(b).map(f => f()).join() + "|" + a.concat(b).map(f => f()).join(); })();`,
    ],
    [
      "one of each position",
      `var pB, pT, pI, pY; var run = true;
for (let x = 'outside', _ = pB = function () { return x; }; run && (x = 'inside', pT = function () { return x; }); pI = function () { return x; }) pY = function () { return x; }, run = false;
var out = [pB(), pT(), pY(), pI()].join();`,
    ],
    [
      "a body closure that writes the copy the update goes on with",
      `var fs = []; for (let i = 0, inc = () => i++; i < 3; fs.push(inc), i++) { fs.push(() => i += 10); } var out = fs.map(f => f()).join() + fs.map(f => f()).join();`,
    ],
    [
      "nested loops with the same name, and continue of the outer one",
      `function f(n) { var r = []; outer: for (let i = 0, k = "a"; i < n; r.push(() => k + i), i++) { for (let i = 0; i < 3; r.push(() => "in" + i), i++) { if (i == 1) continue outer; k += i; } } return r.map(g => g()).join(); }
var out = f(3);`,
    ],
    [
      "continue and break to a label",
      `var r = []; L: for (let i = 0; i < 3; r.push(() => i), i++) { for (var j = 0; j < 3; j++) { if (j == 1) continue L; if (i == 2) break L; i += 0; } } var out = r.map(f => f()).join();`,
    ],
    [
      "a loop inside a function of the update",
      `var r = []; for (let i = 0; i < 2; (() => { for (let i = 5; r.push(() => i), i < 6; i++); })(), i++) r.push(() => i); var out = r.map(f => f()).join();`,
    ],
    [
      "a pattern in the head",
      `var r = []; for (let [i, j] = [0, 5], s = () => i + j; i < j; r.push(() => i * j), i++, j--) r.push(s()); var out = r.map(f => typeof f == "number" ? f : f()).join();`,
    ],
    [
      "an update that assigns a pattern",
      `var r = []; for (let a = 0, b = 1, f = () => a; r.push(() => a + b), a < 9; [a, b] = [b, a + b]) r.push(f); var out = r.map(g => g()).join();`,
    ],
    [
      "a pattern, a written one of two names",
      `function f(o) { var r = []; for (let { a, b } = o, g = () => a + b; a < 3; r.push(g, () => a * b), a++) { b *= 2; } return r.map(f => f()).join(); } var out = f({ a: 0, b: 1 });`,
    ],
    [
      "no condition, and a return",
      `function f() { for (let i = 0, g = () => i; ; i++) { if (i === 2) return g() + "," + i; } } var out = f();`,
    ],
    [
      "the closure is the update",
      `var r = []; for (let i = 0; (() => i < 3)(); i++) r.push(i); for (let i = 0, d = () => { i++; }; i < 3; d()) { r.push(i); if (r.length > 5) break; } var out = r.join();`,
    ],
    [
      "a value that changes its type",
      `var r = []; for (let i = 0; r.push(function () { return typeof i + i; }), i !== null; i = i === 0 ? "s" : i === "s" ? undefined : null); var out = r.map(f => f()).join();`,
    ],
    [
      "continue through finally",
      `var r = []; for (let i = 0; r.push(() => i), i < 2; i++) { try { if (i == 0) continue; r.push(() => -i); } finally { i += 0.5; } } var out = r.map(f => f()).join();`,
    ],
    [
      "a method's this",
      `class K { m() { for (let i = 0; this.a.push(() => i + this.k), i < 2; i++); } constructor() { this.a = []; this.k = 5; } }
var k = new K(); k.m(); var out = k.a.map(f => f()).join();`,
    ],
    [
      "a class of the head",
      `var r = []; for (let i = 0, C = class { f = i; static s() { return i; } }; i < 2; i++) { r.push(new C().f + C.s()); } var out = r.join();`,
    ],
    [
      "an outer binding of the name",
      `function f(a) { for (let a = 0, g = () => a; a < 2; a++) { var h = g; } return h() + "," + a; } var out = f(9);`,
    ],
    [
      "a generator that yields in the head",
      `function* g() { var r = []; for (let i = yield 0; r.push(() => i), (yield i) < 2; i++) r.push(() => i *= 2); return r; } var it = g(); it.next(); it.next(0); it.next(0); it.next(1); var a = it.next(5).value; var out = a.map(f => f()).join() + a.map(f => f()).join();`,
    ],
    [
      "a generator's body and update",
      `function* g(a) { for (let i = 0; a.push(() => i), i < 3; i += yield i) { yield "b" + i; } }
var a = [], s = [], it = g(a); for (let r = it.next(1); !r.done; r = it.next(1)) s.push(r.value); var out = s.join() + a.map(f => f()).join();`,
    ],
    [
      "a numeric and a string condition",
      `var fs = []; for (let i = 3; fs.push(() => i), i; i--); for (let s = "abc"; fs.push(() => s), s; s = s.slice(1)); var out = fs.map(f => f()).join();`,
    ],
  ])("%s", agrees, SLOW);

  it(
    "on both backends",
    () =>
      printsAsNode(
        `var r = []; for (let i = 0, g = () => i; r.push(() => i), i < 2; r.push(() => i++), i++) r.push(g, () => (i += 5));
print("" + r.map((f) => f()).join()); print("" + r.map((f) => f()).join());`,
        ["wasmgc", "linear"],
      ),
    SLOW,
  );

  it(
    "a loop of an async function",
    () =>
      printsAsNode(
        `var r = [];
async function f() {
  for (let i = 0, g = () => i; r.push(() => i), i < (await 3); i++) { await null; r.push(g, () => i++); if (i == 1) continue; await i; }
}
f().then(() => { print(r.map((f) => f()).join()); print(r.map((f) => f()).join()); });`,
      ),
    SLOW,
  );

  it.each([
    ["a name read by its own initializer", `for (let i = i + 1; i < 1; i++);`],
    ["a closure before its name's declarator", `for (let f = () => i, i = 0; i < 1; i++) f();`],
  ])(
    "agrees with node on %s",
    (_name, loop) =>
      agreesWithNode(
        `var out = (function () { try { ${loop} } catch (e) { return e.name; } })() + "";`,
        true,
        runnerOptions(),
      ),
    SLOW,
  );
});

describe("#9101 — a name declared again in a block or a switch body", () => {
  it.each([
    [
      "a parameter, let, var and const, also a catch parameter and a name a block declares alone",
      `function fn(a) { let b = 1; var c = 1; const d = 1; { const a = 2; const b = 2; let c = 2; const d = 2; var r = [a, b, c, d].join(); } return r + [a, b, c, d]; }
function g() { var a = 1, s = ""; try { throw 'stuff3'; } catch (a) { { const a = 3; s += a; } s += a; } return s + a; }
function h(c) { var s = ""; if (c) { var v = 1; { let v = "in"; s += v; } s += v; } return s + v; }
var out = fn(1) + g() + h(1) + h(0);`,
    ],
    [
      "a written loop variable beside an unwritten inner one",
      `var count = 0; for (let x = 0; x < 10;) { x++; count++; { let x = "hello"; continue; } } var out = String(count);`,
    ],
    [
      "the same with closures and a value of another type",
      `var out = (function () { var s = ""; for (let x = 0; x < 3; x++) { let y = x; { let x = "h" + y; s += x; let y2 = () => x; s += y2(); } } return s; })();`,
    ],
    [
      "a var that a block's name hides, with and without a value",
      `function f() { { let c = 2; } return typeof c; var c = 1; } function g() { { const c = 2; var s = c; } var c; return s + typeof c; } var out = f() + g();`,
    ],
    [
      "a var beside a class and a catch parameter",
      `function f(a, b) { var c = a; { let c = b; var g = () => c; } if (a) { class c {} var t = typeof c; } for (let c of [1]) t += c; try { throw 1; } catch (c) { t += c; } return c + g() + t; } var out = f(1, 2);`,
    ],
    [
      "a var with a name of the block inside its loop",
      `function f(n) { for (var i = 0, s = 0; i < n; i++) { let s2 = i; { let i = 100; s += i; } s += s2; } return s; } var out = String(f(4));`,
    ],
    [
      "a switch body beside the script's binding, with a clause that falls through",
      `let x = 'outside'; var p, q, r;
switch (null) { default: let x = 'inside'; p = function () { return x; }; case 0: q = function () { return x; }; }
switch (0) { case 0: r = function () { return x; }; case 1: let x = 5; }
var out = [p(), q(), r(), x].join();`,
    ],
    [
      "a switch body beside a parameter",
      `function f(p) { var s = ""; switch (p) { case 1: let p = 5; s += p; case 2: { let p = "b"; s += p; } break; default: s += typeof s; } return s + p; } var out = f(1) + f(2) + f(3);`,
    ],
    [
      "a clause entered past the declaration",
      `function f(v) { switch (v) { case 0: let x = 1; case 1: x = 2; return x; default: return typeof x; } } function g(v) { try { return f(v); } catch (e) { return e.name; } } var out = [g(0), g(1), g(2)].join();`,
    ],
    [
      "a closure of such a clause",
      `function f(p) { var g = []; switch (p) { case 1: let v = 5; g.push(() => v++); case 2: g.push(() => v); } return g; } var a = f(1), out = a[0]() + "," + a[1](); try { f(2)[0](); } catch (e) { out += e.name; }`,
    ],
    [
      "a case test that reads the block's name",
      `function f(k) { switch (k) { case (() => x)().length: return 1; default: let x = "a"; return x; } } var out; try { out = f(1); } catch (e) { out = e.name; }`,
    ],
    [
      "a discriminant that reads the outer binding",
      `let x = 1; switch (x) { case 1: let x = 2; { let x = 3; } var out = x; } out += "" + x;`,
    ],
    [
      "a new binding for each entry",
      `var out = []; for (var n of [0, 1, 2]) switch (n) { default: let v = n; out.push(() => v); case 1: let w = n * 2; out.push(() => w); } out = out.map(f => f()).join();`,
    ],
    [
      "a class of a switch body is not bound behind it",
      `switch (0) { default: class x {} }
var out; try { x; } catch (e) { out = e.name; }`,
    ],
    [
      "a class of a block named as a built-in",
      `var s = ""; { class Math { static max() { return 9; } } s += Math.max(1, 2); } s += Math.max(1, 2); var out = s;`,
    ],
    [
      "a var in a catch of its name",
      `function f() { try { throw 1; } catch (e) { var e = 5; var r = e; } return r + "," + e; } var out = f();`,
    ],
    [
      "a var and a function of one name, and a block's function",
      `function f() { var g; function g() { return 1; } return typeof g; } function h() { var g = 1; function g() { return 1; } return typeof g; } function k() { { function g() {} } var g; return typeof g; } var out = f() + h() + k();`,
    ],
    [
      "a var of a formal's name in a pattern",
      `function f({ c }) { var c; { let c = 2; } return c; } var out = String(f({ c: 7 }));`,
    ],
    [
      "an inner object that nothing writes beside a written number",
      `let u = 0; for (let i = 0; i < 2; i++) { let u = { a: 1 }; u.a += i; var w = u.a; } u++; var out = w + "," + u;`,
    ],
  ])("%s", agrees, SLOW);
});

describe("#9101 — a pattern's length leaf in a script's binding", () => {
  it.each([
    [
      "var, let and const",
      `var [...{ length }] = [1, 2, 3]; let [...{ length: l2 }] = [4, 5]; const [...{ length: l3 }] = [4]; var n = length + 1; var out = [length, l2, l3, n, typeof length].join();`,
    ],
  ])("%s", agrees, SLOW);
});

describe("#9101 — a sloppy let that a line break ends", () => {
  it.each([
    [
      "in the body of a label and of loops",
      `if (false) { L: let
 {} while (0) let // c
 {} }
for (var x in null) let
x = 1;
var out = String(x);`,
    ],
    [
      "read and before a block that runs",
      `var let = 3, s = ""; for (var v of [1, 2]) let
{ s += v; } if (1) let
s += let; var out = s;`,
    ],
    [
      "one inside the block of another, after a comment",
      `var let = 3, s = ""; if (1) let/**/
{ s += 1; if (1) let
{ s += 2; } } var out = s;`,
    ],
  ])("%s", agrees, SLOW);

  it.each([
    ["if (0) let\n{}", "if (0) let;{}"],
    ["while (0) let // c\nx", "while (0) let;    \nx"],
    ["if (1) let/**/\n{}", "if (1) let;   \n{}"],
    ["if (1) let\n{ if (1) let\n{} }", "if (1) let;{ if (1) let;{} }"],
    ["if (0) let\n[a] = 1", undefined],
    ["let\nx = 1", undefined],
    ["if (0) { let\n x = 1; }", undefined],
    ["'use strict'; if (0) let\n{}", undefined],
    ["function f() { if (0) let\n{} }", undefined],
  ])("%j", (source, ended) => {
    expect(maskLetStatements(source)).toBe(ended ?? source);
  });

  const twice = `var let = 3;
if (1) let
{ print(1); }
function f() { return 1; }
let q = 1;
let q = 2;`;
  const at = (errors: readonly { message: string; line: number; column: number }[]) =>
    errors
      .filter(({ message }) => message === "Duplicate identifier 'q'")
      .map(({ line, column }) => `${line}:${column}`);

  it(
    "keeps the lines behind it, on the Prepared path and on the ordinary one",
    async () => {
      expect(at((await compileAfterRpc(twice, runnerOptions())).errors)).toEqual(["6:5"]);
      const script = { fileName: "test.js", allowJs: true, inferModuleStrictArguments: false } as const;
      expect(at((await compile(twice, script)).errors)).toEqual(["6:5"]);
    },
    SLOW,
  );

  it("is inserted with a map back to the source", () => {
    const { source, positionMap } = insertLetSemicolons("if (1) let\n{ if (1) let/**/\n{ a; } }");
    expect(source).toBe("if (1) let;\n{ if (1) let;/**/\n{ a; } }");
    expect(positionMap.toInputOffset(source.indexOf("a;"))).toBe(30);
    expect(insertLetSemicolons("if (1) {}").positionMap.isIdentity).toBe(true);
  });

  it(
    "runs on the ordinary path",
    async () => {
      vi.restoreAllMocks(); // `agrees` closes the direct generators
      const source = `var let = 3, s = 0; if (1) let
{ s += let; if (1) let
{ s += 10; } } if (s !== 13) throw new Error("s");`;
      const result = await compile(source, {
        fileName: "test.js",
        allowJs: true,
        inferModuleStrictArguments: false,
      });
      expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
      const { instance } = await WebAssembly.instantiate(result.binary, {});
      expect(() => (instance.exports.__module_init as (() => void) | undefined)?.()).not.toThrow();
    },
    SLOW,
  );
});
