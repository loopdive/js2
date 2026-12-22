// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8532) A spread argument in a call of a built-in method, of a built-in static and of a function declaration.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it.each([
  ["push", `var a = [1, 2], xs = [8, 9]; a.push(...xs); var out = a.join();`],
  ["concat and slice", `var a = [1, 2, 3], xs = [1, 2]; var out = a.concat(...xs).join() + a.slice(...xs).join();`],
  ["indexOf and join", `var out = [5, 6].indexOf(...[6]) + ["a", "b"].join(...["-"]);`],
  [
    "String and Map methods",
    `var m = new Map(); m.set(...["a", 2]); var out = "a".concat(...["b", "c"]) + m.get("a");`,
  ],
  ["Math.max", `var xs = [3, 7, 5]; var out = Math.max(...xs) + "," + Math.max(1, ...xs, 9) + Math.min(...[]);`],
  ["a summed Math.max", `function f(xs) { var s = 1; s += Math.max(...xs); return s; } var out = "" + f([1, 2]);`],
  [
    "a replaced Math.max",
    `Math.max = function () { return arguments.length; }; var out = "" + Math.max(...[4, 5, 6]);`,
  ],
  ["Object.keys", `var out = Object.keys(...[{ a: 1, b: 2 }]).join();`],
  ["Array.of", `var out = Array.of(...[1, 2], 3).join() + String.fromCharCode(...[72, 105]);`],
])("a built-in: %s", (_name, source) => agrees(source), 180000);

it.each([
  ["a declaration", `function f(x, y) { return x + y; } var xs = [1, 2]; var out = "" + f(...xs); var n = f(3, 4);`],
  [
    "results of each type",
    `var xs = [1]; function b() { return 1 === 1; } function n() { return 1; } var p = b(...xs), q = n(...xs); var out = p + "," + q;`,
  ],
  ["another count", `function f() { return arguments.length; } var out = "" + f(9, ...[10, 11]) + f(...[]);`],
  [
    "forwarding",
    `function f(...a) { return a.join(); } function g(a, ...args) { return f(0, ...args, a); } var out = g(1, 2, 3);`,
  ],
  ["recursion", `function f(n, ...r) { return n === 0 ? r.join() : f(n - 1, ...r, n); } var out = f(4);`],
  [
    "a function in a function",
    `function g(xs) { function f(x, y) { return x + y; } return f(...xs); } var out = "" + g([1, 2]);`,
  ],
  ["defaults", `function f(a = 5, b) { return a + "/" + b; } var out = f(...[undefined, , 3]) + f(...[]);`],
  [
    "a strict receiver",
    `var xs = [1]; function f() { "use strict"; return this === undefined; } var out = "" + f(...xs);`,
  ],
  [
    "a method's receiver",
    `var o = { n: 5, m(a, b) { return this.n + a + b; } }, k = "m", xs = [1, 2]; var out = "" + o.m(...xs) + o[k](...xs);`,
  ],
  [
    "a rewritten declaration",
    `var xs = [1, 2]; function f(x, y) { return x * y; } f = function (x, y) { return x + y; }; var out = "" + f(...xs);`,
  ],
])("a function: %s", (_name, source) => agrees(source), 180000);

it("evaluates each argument once and in order", async () => {
  await agrees(`
    var log = []; function n(x) { log.push(x); return x; }
    var a = [0]; a.push(n(1), ...(n("s"), [2, 3]), n(4), ...[n(5)]);
    var out = Math.max(n(6), ...[n(7)], n(8)) + log.join() + a.join();`);
}, 180000);

it("steps the iterator before the call and calls nothing where it throws", async () => {
  await agrees(`
    var log = [], a = [1];
    function f() { log.push("called"); }
    function attempt(xs) {
      try { a.push(...xs); } catch (e) { log.push(e.name); }
      try { f(...xs); } catch (e) { log.push(e.name); }
      try { Math.max(...xs); } catch (e) { log.push(e.name); }
    }
    var it = {};
    it[Symbol.iterator] = function () {
      var k = 0;
      return {
        next: function () { log.push(k); if (k === 2) throw new RangeError("x"); return { value: k++, done: false }; },
        return: function () { log.push("return"); return {}; },
      };
    };
    [it, 5, null, undefined, {}].forEach(attempt);
    var out = log.join() + a.join();`);
}, 180000);

it("reads a replaced array iterator, holes, and lists of none and of 10,000", async () => {
  await agrees(`
    var holes = [1, , 3], a = [], many = [];
    a.push(...holes);
    function count(...r) { return r.length + "," + (1 in r) + "," + r[r.length - 1]; }
    for (var i = 0; i < 10000; i++) many.push(i);
    var b = []; b.push(...many);
    var out = [a.length, 1 in a, count(...holes), count(...[]), Math.max(...holes), b.length, count(...many), Math.max(...many)];
    Array.prototype[Symbol.iterator] = function () {
      var k = 0;
      return { next: function () { return { value: 7, done: k++ >= 2 }; } };
    };
    a.push(...many);
    out = out.join() + a.join() + count(...many) + Math.max(...many);`);
}, 180000);
