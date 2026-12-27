// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10144: a variable declared without a value is one of numbers where no read finds its `undefined` and each store is a
// number: `var i; for (i = 0; …)` is as `for (var i = 0; …)`. Any other keeps the value that it has in JavaScript.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction } from "./helpers/wat-functions.js";

const SLOW = 300_000;

const PRELUDE = `"use strict";
var out = "";
function put(v) { out += (Object.is(v, -0) ? "-0" : typeof v + String(v)) + ";"; }
function each(f) { [0, 1, 2, 3].forEach(function (k) { try { put(f(k)); } catch (e) { put(e.name); } }); }
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "a read that some path reaches without a store",
    `each(function (k) { var x; if (k > 1) x = k; return x; });
each(function (k) { var x; if (k > 1) x = k; else x = -k; return x; });
each(function (k) { var x; for (var i = 0; i < k; i++) x = i; return x; });
each(function (k) { var x; while (k-- > 1) { x = k; } return x; });
each(function (k) { var x; do { if (k > 1) break; x = 1; } while (k++ < 1); return x; });
each(function (k) { var x; k > 1 && (x = k); return x; });
each(function (k) { var x, y; y = k > 1 ? (x = 2) : 3; put(y); return x; });
each(function (k) { var x; switch (k) { case 1: x = 1; case 2: put(x); break; default: x = 5; } return x; });
each(function (k) { var x; a: { if (k > 1) break a; x = 3; } return x; });
each(function (k) { var x; put(x); x = k; put(x); return x + 1; });
each(function (k) { var x; x++; return x; });
each(function (k) { var x; x += k; return x; });
each(function (k) { var x; return x === undefined ? (x = 1) : x; });
each(function (k) { var x; return typeof x + (x = 1); });
each(function (k) { var x; [k][0] ? x = 1 : 0; return [x, x === void 0].join(); });`,
  ],
  [
    "code that ends early",
    `function fail(k) { if (k > 1) throw new TypeError("no"); return k; }
each(function (k) { var x; try { x = fail(k); } catch (e) { put(x); } return x; });
each(function (k) { var x; try { fail(k); x = 1; } finally { put(x); } return x; });
each(function (k) { var x; try { if (k > 1) return k; x = 1; } finally { put(x); } return x; });
each(function (k) { var x; try { x = 1; fail(k); x = 2; } catch (e) { x = x + 10; } return x; });
each(function (k) { var x; for (;;) { if (k > 2) break; x = k; if (k > 0) return x; k = 5; } return x; });
each(function (k) { var x; o: for (var i = 0; i < 3; i++) { for (;;) { if (i < k) continue o; x = i; break; } put(x); } return x; });`,
  ],
  [
    "stores of something else",
    `each(function (k) { var x; x = 1; if (k > 1) x = "s"; return x + 1; });
each(function (k) { var x; x = 1; if (k > 1) x = undefined; return x; });
each(function (k) { var x; x = 1; if (k > 1) x = null; return x; });
each(function (k) { var x; x = k > 1; return x; });
each(function (k) { var x; x = 1; x += k > 1 ? "a" : 1; return x; });
each(function (k) { var x; x = [1, "b", null, 4][k]; return x; });
each(function (k) { var x; x = { a: 1 }["a" + k]; return x; });
each(function (k) { var x, y; y = "t"; x = 1; if (k > 1) x = y; return x; });
each(function (k) { var x, y; x = 1; y = x; x = k > 1 ? [y] : y; y = x; return y; });
each(function (k) { var x; x = 1; if (k > 1) x = 2n; return x; });
each(function (k) { var x; x = 5; x &&= k > 1 ? "and" : 1; return x; });
each(function (k) { var x; x ??= k; return x; });
each(function (k) { var x; x = 0; x ||= k > 1 && "or"; return x; });
each(function (k) { var x; x = 1; for (x in { a: 1 }) put(x); return x; });
each(function (k) { var x; x = 1; for (x of [k, "e"]) put(x); return x; });
each(function (k) { var x; x = 1; [x] = [k > 1 ? "p" : 2]; return x; });
each(function (k) { var x; x = 1; ({ x } = { x: k > 1 ? "q" : 2 }); return x; });
each(function (k) { var x; x = 1; x = (function (a) { return a; })(k > 1 ? "r" : 2); return x; });
each(function (k) { var x; x = 1; if (k > 1) { function g() {} x = g; } return typeof x; });
each(function (k) { var x; x = 1; var x; return x; });
each(function (k) { var x; x = 1; var x = "again"; return x; });`,
  ],
  [
    "functions that share the variable",
    `each(function (k) { var x; function read() { return x; } put(read()); x = k; put(read()); return x; });
each(function (k) { var x; function add() { x = "a"; } x = k; if (k > 1) add(); return x; });
each(function (k) { var x; x = k; var add = () => { x++; return x; }; add(); return add() + x; });
each(function (k) { var x; var read = () => x; if (k > 1) x = k; return read(); });
each(function (k) { let x; const read = () => x; put(read()); x = k; return read(); });
each(function (k) { var all = []; for (var i = 0; i < 3; i++) { let x; x = i * k; all.push(() => x++); } all[0](); return all.map((f) => f()).join(); });
each(function (k) { var all = []; for (var i = 0; i < 3; i++) { let x; if (i < k) x = i; all.push(x); } return String(all); });
each(function (k) { var x; x = k; return (function (x) { x = "own"; return x; })(1) + x; });`,
  ],
  [
    "names in blocks, loops and before their declaration",
    `each(function (k) { for (var i = 0; i < 3; i++) { var x; if (i === 1) x = k; put(x); } return x; });
each(function (k) { for (var i = 0; i < 3; i++) { let x; if (i === 1) x = k; put(x); } return i; });
each(function (k) { x = k; var x; return x; });
each(function (k) { if (k) { x = k; let x; return x; } return 0; });
each(function (k) { { var x; x = k; } return x; });
each(function (k) { if (k > 1) { var x; x = k; } return x; });
each(function (k) { var x; { let x; x = "inner"; put(x); } x = k; return x; });
each(function (k) { for (var i, n = 3; n > k; n--) { put(i); i = n; } return i; });
each(function (k) { for (let i, n = 3; n > k; n--) { put(i); i = n; } return n; });
each(function (k) { var arguments_; arguments_ = arguments.length; return arguments_; });`,
  ],
  [
    "numbers of all kinds, and what the program does with them",
    `each(function (k) { var x; x = [-0, NaN, 1e300, 2147483648][k] * 1; put(x); x = -x; return x; });
each(function (k) { var x, y, z; x = y = z = k / 2; x++; --y; z **= 2; return [x, y, z].join(); });
each(function (k) { var x; x = 2147483647; x += k; x++; return x; });
each(function (k) { var x; x = 0; x = -x; return x; });
each(function (k) { var x; x = k; return { x, y: x }.x + "" + x; });
each(function (k) { var x; x = k; return x.toFixed(1) + [x][0] + (x || "none") + (x ? 1 : 2) + typeof x; });
each(function (k) { var i, j, s; for (s = "", i = 0, j = 5; i < j; i++, j--) s += "abcdef"[i] + "abcdef".charCodeAt(j); return s + i + j; });
each(function (k) { var i, n, a = [3, 1, 2]; for (i = 0; i < a.length; i++) for (n = i; n--; ) if (a[n] > a[n + 1]) { var t; t = a[n]; a[n] = a[n + 1]; a[n + 1] = t; } return a.join() + i + n; });
each(function (k) { var i; for (i = k; i < 6; i += 2); return i; });`,
  ],
  [
    "generators and async functions",
    `each(function (k) { function* g() { var i; for (i = 0; i < k; i++) { var got; got = 0; got += yield i; put(got); } return i; }
  var it = g(), r, all = []; for (r = it.next(); !r.done; r = it.next(7)) all.push(r.value); return all.join() + r.value; });
each(function (k) { function* g() { var x; try { yield 1; x = 2; yield x; } finally { put(x); } } var it = g(); it.next(); if (k > 1) it.next(); it.return(3); return k; });
each(function (k) { async function f() { var x; x = 1; await 0; x += k; put(x); return x; } f(); return k; });`,
  ],
];

describe("#10144 variables declared without a value", { timeout: SLOW }, () => {
  it.each(ROWS)("%s", (_name, body) => agreesWithNode(PRELUDE + body));

  // The calls of both functions are known. The second writes its parameter, so neither takes a number.
  it("a parameter that is a number in each call, but no variable of numbers", () =>
    agreesWithNode(`${PRELUDE}each(function (k) { var x = 0; if (k > 1) x = k; return x; });
each(function (k) { var x; x = k; return x; });
each(function (k) { k--; return 5; });`));

  it("a direct eval and `with` may read and store it", () =>
    agreesWithNode(`var out = "";
function put(v) { out += typeof v + String(v) + ";"; }
function f(k) { var x; put(eval("x")); x = k; eval("x = 's'"); return x; }
put(f(1));
function g(o) { var x; x = 1; with (o) { x = "w"; } return x; }
put(g({})); put(g({ x: 2 }));
`));

  it("the counter and the sum need no box", async () => {
    const source = `var out = "", texts = ["a b", "c"];
function spaces(text) { var i, n; n = 0; for (i = 0; i < text.length; i++) if (text.charCodeAt(i) === 32) n++; return n; }
texts.forEach(function (text) { out += spaces(text); });`;
    const { errors, wat } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    expect(errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
    const [, loop] = watFunction(wat!, "spaces").split(/\(loop\b/);
    expect(loop).toMatch(/i32\.lt_s|f64\.lt/);
    expect(loop).not.toMatch(/__js_try_i31|__js_add/);
  });

  // Each `a` is asked about before the variable that it takes its value from.
  it("the order of the declarations does not matter", async () => {
    const source = `var out = "";
function chain(k) { var a, b, c; c = 4; b = c; a = b; for (var i = 0; i < 3; i++) { b = c; a = b; c++; } return a + k; }
function most(k) { var max, len, i; max = 0; for (i = 0; i < 9; i++) { len = (i * 7) % 5; if (len > max) max = len; } return max; }
out += chain(1); out += most(1);`;
    const { errors, wat } = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
    expect(errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
    for (const name of ["chain", "most"]) expect(watFunction(wat!, name)).not.toMatch(/\(local [^)]*(eqref|anyref)/);
    await agreesWithNode(source);
  });
});
