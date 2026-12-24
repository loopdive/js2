// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8489 — a local that a function inside its own uses and somebody writes after its declaration is one cell both share;
// one nobody writes is copied. Each program prints as node does; a shape that is not modelled is refused by name.
import { afterEach, expect, it, vi } from "vitest";
import { requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
/** Each body is a function `f<n>` of its own, called once, whose answer is printed. */
const functions = (bodies: readonly string[]): string =>
  bodies.map((body, n) => `function f${n}(a, b) { ${body} } print(f${n}(1, 2));`).join("\n");
const agrees = (what: string, ...bodies: readonly string[]) =>
  it(what, async () => printsAsNode(functions(bodies)), SLOW);

agrees(
  "a logical assignment to a shared local or parameter",
  "let k = 0, m = 1, n; const g = () => [k, m, n].join(); k ||= 5; m &&= 7; n ??= 9; return g();",
  "let k = 0; const h = () => (k ||= 3); h(); k &&= k + 1; return h() + k;",
  "const g = () => a + ',' + b; a &&= 0; b ??= 5; return g();",
);

agrees(
  "a written `let` a closure reads",
  "let k = 1; const g = () => k; k = 2; return g();",
  "let k = 1; k = 2; const g = () => k; return g();",
  "let k; const g = () => k; k = 2; return g();",
  "let k = 'a'; const g = () => k; k = 'b'; return g();",
  "let k = [1]; const g = () => k.length; k = [1, 2]; return g();",
  "let k = true; const g = () => k; k = false; return g();",
  "let k = null; const g = () => k; k = { p: 5 }; return g().p;",
  "let k = function () { return 1; }; const g = () => k(); k = function () { return 2; }; return g();",
  "let k = 1; const g = () => () => k; const h = g(); k = 3; return h();",
);

agrees(
  "a closure that writes",
  "let k = 1; const g = () => { k++; }; g(); g(); return k;",
  "let k = 1; const g = () => { k += 10; }; k = 5; g(); return k;",
  "let k = 1; const g = () => () => { k += 2; }; g()(); return k;",
  "let k = 0; const g = () => { k += 0.5; }; g(); return k;",
  "let k = 2147483647; const g = () => { k++; }; g(); return k;",
  "let k = 1; const o = { get v() { return k; }, set v(n) { k = n; } }; k = 4; const r = o.v; o.v = 6; return r + ',' + k;",
  "let k = a; const g = () => ++k; const h = () => ++k; return g() + ',' + h() + ',' + k;",
);

agrees(
  "every spelling of a write",
  "let k = 1; const g = () => k; [k] = [7]; return g();",
  "let k = 1; const g = () => k; ({ k } = { k: 8 }); return g();",
  "let k = 0; const g = () => k; for (k of [1, 2, 3]) { } return g();",
  "let k = 1; const g = () => k; try { k = 2; throw 1; } catch (e) { k++; } finally { k *= 10; } return g();",
  "let k = 3; const g = () => k; k--; --k; return g();",
  "let k; if (a) k = 1; else k = 2; const g = () => k; k++; return g();",
);

agrees(
  "a name from a pattern",
  "let [x, y] = [1, 2]; const g = () => x + y; x = 5; return g();",
  "let { x, y: [z] } = { x: 1, y: [2] }; const g = () => { z += x; }; x = 10; g(); return z;",
  "const fs = []; for (let [x, y] of [[1, 2], [3, 4]]) { fs.push(() => x + y); x = 10; } return fs[0]() + ',' + fs[1]();",
);

agrees(
  "a loop body makes one per round",
  "const fs = []; for (let i = 0; i < 2; i++) { let k = i; fs.push(() => k); k += 10; } return fs[0]() + ',' + fs[1]();",
  "const fs = []; let n = 0; while (n < 2) { let k = n; fs.push(() => ++k); n++; } return fs[0]() + ',' + fs[0]() + ',' + fs[1]();",
  "const fs = []; let n = 0; do { let k; fs.push(() => k); if (n === 0) k = 'x'; } while (n++ < 1); return fs[0]() + ',' + fs[1]();",
  "const fs = []; for (let x of [1, 2]) { fs.push(() => x); x = x * 2; } return fs[0]() + ',' + fs[1]();",
  "const fs = []; for (let x of [1, 2]) fs.push(() => ++x); return fs[0]() + ',' + fs[0]() + ',' + fs[1]();",
  "const fs = []; for (let x of 'ab') { fs.push(() => x); x += '!'; } return fs[0]() + fs[1]();",
  "const fs = []; for (let x in { p: 1, q: 1 }) { fs.push(() => x); x += '!'; } return fs[0]() + fs[1]();",
  "const fs = []; for (let x in { p: 1, q: 1 }) fs.push(() => x); return fs[0]() + fs[1]();",
);

agrees(
  "a caught error",
  "try { throw 4; } catch (e) { const g = () => e; return g(); }",
  "try { throw 4; } catch (e) { const g = () => e; e = 5; return g(); }",
  "try { throw { x: 1, y: [2] }; } catch ({ x, y: [z] }) { const g = () => x + ',' + z; x = 5; z = 6; return g(); }",
  "const fs = []; for (const v of [1, 2]) { try { throw v; } catch (e) { fs.push(() => e++); } } return fs[0]() + ',' + fs[0]() + ',' + fs[1]();",
  "try { throw 1; } catch (e) { let g; try { throw 2; } catch (e) { g = () => { e += 10; return e; }; } return g() + ',' + g() + ',' + e; }",
  "try { throw 1; } catch (e) { var e = 2; const g = () => e; return g(); }",
  "let r; try { throw 1; } catch (e) { var e = 2; r = (() => e)(); } return e + ',' + r;",
  "try { throw 1; } catch (e) { for (var e in { p: 1 }); const g = () => e; return g(); }",
);

agrees(
  "a callback put in place of its call captures nothing, a closure beside it does",
  "const w = [1, 2, 3]; let n = 0; w.forEach((x) => { n += x; }); return n;",
  "const w = [1, 2, 3]; let n = 0; const g = () => n; w.forEach((x) => { n += x; }); return g();",
  "const w = [1, 2, 3]; var n = 0; const g = () => n++; w.forEach((x) => { n += x; }); g(); return n;",
  "const w = [1, 2, 3]; const fs = []; for (let i = 0; i < 3; i++) { w.forEach((x) => { i += x; }); fs.push(() => i); } return fs.length + ',' + fs[0]();",
);

agrees(
  "a parameter, through `arguments` and a `var` of its name too",
  "const g = () => a; a = 9; return g();",
  "const g = () => a; return g();",
  "const g = () => a; arguments[0] = 9; return g();",
  "'use strict'; const g = () => a; arguments[0] = 9; return g();",
  "var a; const g = () => a; a = 7; return g();",
  "const g = () => a; function a() { } return typeof g();",
);

it(
  "a parameter of an arrow function whose body is an expression",
  () =>
    printsAsNode(`var assign = (a) => (a = 2, () => a); print(assign(1)());
var inc = (a) => (a++, () => a); print(inc(1)());
var add = (a) => (a += "z", () => a); print(add("q")());
var count = (a) => () => ++a; var c = count(1); c(); print(c());
var pat = ([a, b]) => (a = 5, () => a + b); print(pat([1, 2])());
var deep = (a) => (b) => (a += b, b = 9, () => a + b); print(deep(1)(2)());
var trimmed = (xs) => xs.map((s) => (s = s.trim()) && xs.filter((t) => t !== s).length); print(trimmed([" a", "b ", "c"]).join());`),
  SLOW,
);

it(
  "a computed key, which runs outside its method",
  () =>
    printsAsNode(`var method = (a) => (a = a + "x", { [a]() { return a; } }); print(method("q").qx());
var getter = (a) => (a = a + "x", { get [a]() { return 5; } }); print(getter("q").qx);
var writes = function () { let k = "a"; const g = () => k; const o = { [k = "b"]() { return 1; } }; return Object.keys(o).join() + g(); }; print(writes());
var alone = function () { let k = "a"; const o = { [k = "b"]() { return 1; } }; return Object.keys(o).join() + k; }; print(alone());`),
  SLOW,
);

it(
  "compiles a function nobody calls",
  () =>
    printsAsNode(`function never(xs) { return xs.map((s) => (s = s.trim()) && xs.filter((t) => t !== s).length); }
var also = (a) => (a++, { get [a]() { return a; } }); print("hello"); print("again");`),
  SLOW,
);

agrees(
  "a write of another binding of the same name",
  "let r = ''; { let k = 1; const g = () => k; r += g(); } { let k = 5; k = 6; r += k; } return r;",
  "const g = () => a; const h = () => { let a = 2; a++; return a; }; return g() + ',' + h();",
);

it(
  "the script, a class and a parameter pattern",
  () =>
    printsAsNode(`{ let k = 1; var g = function () { return k; }; k = 2; } print(g());
var fs = []; for (let x of [1, 2]) { fs.push(function () { return x; }); x = x * 10; } print(fs[0]() + "," + fs[1]());
try { throw 1; } catch (e) { var h = () => e; e = 2; } print(h());
var make = function () { let done = false; return { set: () => { done = true; }, get: () => done }; };
var one = make(), two = make(); one.set(); print(one.get()); print(two.get());
class C { constructor() { let k = 1; const g = () => k; k = 2; this.v = g(); } m(n) { const g = () => n++; g(); return n; } }
print(new C().v); print(new C().m(4));
var pat = function ({ x }, [y]) { const g = () => x + y; x = 10; return g(); }; print(pat({ x: 1 }, [2]));`),
  SLOW,
);

agrees(
  "a number that becomes a string",
  "let k = 1; const g = () => k; k = 'a'; return g();",
  "let k = 1; const g = () => k; const r = g(); k = 'a'; return r + g() + k;",
);

it.each([
  ["a closure in the head of a `for`", "let g; for (let i = 0, h = () => i; i < 2; i++) g = h; return g();", '"i"'],
  ["a closure made before the declaration", "const g = () => k; let k = 1; k = 2; return g();", '"k"'],
  [
    "a closure in the parameter list over a written parameter",
    "const f = function (p, q = () => p) { p = 5; return q(); }; return f(1);",
    '"p"',
  ],
])(
  "refuses %s by name",
  async (_what, body, named) => {
    const result = await compileAfterRpc(functions([body]).replace(/print\((.*)\);$/, "$1;"), runnerOptions());
    expect(result.success).toBe(true);
    expect((requiredPreparedAbortBodies(result) ?? []).some(({ detail }) => detail.includes(named))).toBe(true);
  },
  SLOW,
);

agrees(
  "a shared local as an operand of a bitwise operator: both operands are evaluated before either becomes a number",
  "let k = 1; const g = () => k; k = 6; let n = 0; for (let i = 0; i < 3; i++) { n = (n + g()) | 0; } return n;",
  "let k = 1; const g = () => k; k = 7; let n = 0; for (let i = 0; i < 2; i++) { n = (g() >>> 1) | 0; } return n;",
  "let k = 1; const log = []; const g = (v) => { log.push(v); return { valueOf() { log.push('v' + v); return v + k; } }; }; k = 2; let n = 0; for (let i = 0; i < 2; i++) { n = g(i) | g(8); } return n + log.join();",
);

agrees(
  "a shared local on the right of `|=` over a counter",
  "let k = 1; const g = () => k; k = 6; let r = 1; for (let i = 0; i < 3; i++) { r |= g(); r &= 14; } return r;",
  "let r = 0; const g = () => ({ valueOf() { throw new TypeError('x'); } }); try { r |= g(); } catch (e) { return e.name + r; }",
);

agrees(
  "a write that only throws, or does nothing, leaves the name what another closure reads (`storesBinding`)",
  "class C { m() { try { C = 1; } catch (e) { return e.name; } } n() { return () => C === this.constructor; } } const c = new C(); return c.m() + c.n()();",
  "const h = function self(n) { if (!n) return 'end'; const w = () => { self = 1; }; const r = () => self(0); w(); return r(); }; return h(1);",
  "const h = function self(n) { 'use strict'; if (!n) return 'end'; const w = () => { try { self = 1; } catch (x) { return x.name; } }; const r = () => self(0); return w() + r(); }; return h(1);",
  "const k = 1; const w = () => { k = 2; }; const r = () => k; let n = ''; try { w(); } catch (e) { n = e.name; } return n + r() + k;",
);
