// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8532) The results of functions that forward a spread or call themselves, and the calls whose arguments the array
// iterator decides.
import { expect, it } from "vitest";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

it.each([
  ["a counted call", `function g(i) { return n(...[i, 2]); }`],
  ["a call counted at run time", `function g(i) { return n(...[i, 2].concat()); }`],
  ["a built-in", `function g(i) { return Math.max(...[i, 2].concat()); }`],
  ["two functions", `function h(xs) { return n(...xs); } function g(i) { var q = h([i, 2]); return q; }`],
])(
  "adds up results a function forwards: %s",
  async (_name, source) => {
    await agrees(`
    function n(a, b) { return a * b; } ${source}
    function sum() { var t = 0; for (var i = 0; i < 3; i++) t += g(i); return t; }
    var out = "" + sum();`);
  },
  600000,
);

it("adds up a recursive function's result", async () => {
  await agrees(`
    function n(a, b) { return a * b; }
    function f(d, xs) { var t = 0; if (d > 0) t += f(d - 1, xs); t += n(...xs); return t; }
    function nothing(x) {} function g() { return nothing(...[1]); }
    var out = f(3, [2, 3]) + "," + g();`);
}, 600000);

const WALK = "function walk(n) { var s = 0; if (n > 0) s += walk(n - 1); return s + 1; }";

it.each([
  ["subtracted", `${WALK} function k() { var t = 100; t -= walk(3); return t; } var out = "" + k();`],
  ["multiplied", `${WALK} function k() { var t = 2; t *= walk(3); return t; } var out = "" + k();`],
  ["raised", `${WALK} function k() { return walk(3) ** 2; } var out = "" + k();`],
  [
    "of two functions",
    `function a(n) { var t = 0; if (n > 0) t += b(n - 1); return t + 1; }
     function b(n) { var u = 0; if (n > 0) u += a(n - 1); return u + 2; }
     function k() { var s = 100; s -= a(4); return s; } var out = "" + k();`,
  ],
  [
    "of a function that only throws or calls itself",
    `function f(n) { if (n > 2) throw n; return f(n + 1); } function k() { var t = 0; t += f(0); return t; }
     var out; try { k(); } catch (e) { out = "caught" + e; }`,
  ],
  [
    "that is a string on one way",
    `function a(n) { var t = 0; t += b(n); return t; }
     function b(n) { var u = 0; if (n > 0) u += a(n - 1); return n === 2 ? "s" : u + 1; } var out = a(4) + a(0);`,
  ],
])("a recursive result %s", (_name, source) => agrees(source), 600000);

it("keeps a recursive function's numbers typed", async () => {
  const result = await compile(`${WALK} var out = "" + walk(3);`, { ...runnerOptions(), emitWat: true });
  expect([...result.wat!.matchAll(/\(local \$\$slot_s (\w+)\)/g)].map(([, type]) => type)).toEqual(["f64"]);
}, 600000);

it.each([
  [
    "a string or a number",
    `function f(n) { if (n < 0) return "negative"; if (n === 0) return 1; return f(n - 1); }
     function once(n) { if (n < 0) return "neg"; return 0; }
     function pick(n) { switch (n) { case 0: return 1; case 1: return "o"; default: return pick(n - 2); } }
     function idle(n) { if (n < 0) return "neg"; if (n === 0) return 0; return idle(n - 1); }
     var out = [f(4), f(-1), f(1) + 1, once(1), once(-1), pick(4) + pick(4), pick(5) + pick(5)].join();`,
  ],
  [
    "a boolean, a number or a string",
    `function f(n) { if (n === 0) return true; if (n === 1) return 7; return f(n - 2); }
     function retry(n) { if (n === 0) return "gave up"; if (n === 2) return true; return retry(n - 1); }
     function compare(a, b, i) { if (i > 9) return 0; if (a[i] !== b[i]) return a[i] > b[i]; return compare(a, b, i + 1); }
     var out = [f(2), f(3), typeof f(4), retry(5), retry(1), compare([1, 2], [1, 3], 0), compare([1], [1], 0)].join();`,
  ],
  [
    "nothing on one way",
    `function bare(n) { if (n > 5) return; if (n === 3) return 3; return bare(n + 1); }
     function skip(n) { if (n > 5) return; if (n === 3) return "hit"; return skip(n + 1); }
     function late(n) { if (n > 5) return undefined; if (n === 3) return 3; return late(n + 1); }
     var out = [bare(0) + 1, typeof bare(4), skip(0), typeof skip(4), late(0) + 1, typeof late(4)].join();`,
  ],
])("a result that is %s", (_name, source) => agrees(source), 600000);

const AREA = "function area(w, h) { return w * h; } function k() { var t = 100; t -= area(...[3, 2]); return t; }";

it.each([
  ["on the constructor", `if (!Array.prototype.last) Array.prototype.last = last;`],
  ["on a variable", `var P = Array.prototype; P.last = last;`],
  ["on an array's prototype", `Object.getPrototypeOf([]).last = last;`],
  ["beside an iterable class", `Array.prototype.last = last; class C { *[Symbol.iterator]() { yield 4; } }`],
  [
    "beside an iterable literal",
    `Array.prototype.last = last; var o = { [Symbol.iterator]() { return [4].values(); } };`,
  ],
])(
  "a new array method leaves a literal's elements typed: %s",
  (_name, source) =>
    agrees(`function last() { return this[this.length - 1]; } ${source} ${AREA} var out = k() + "," + [4, 5].last();`),
  600000,
);

const SEVENS = `function () { var k = 0; return { next: function () { return { value: 7, done: k++ >= 2 }; } }; }`;
const ONCE = `function () { var done = this.seen === true; this.seen = true; return { value: 7, done: done }; }`;
const NEXT = "Object.getPrototypeOf([][Symbol.iterator]())";

it.each([
  ["through a variable", `var P = Array.prototype; P[Symbol.iterator] = ${SEVENS};`],
  ["through an array's prototype", `Object.getPrototypeOf([])[Symbol.iterator] = ${SEVENS};`],
  ["through an array's constructor", `[].constructor.prototype[Symbol.iterator] = ${SEVENS};`],
  ["by definition", `Object.defineProperty(Array.prototype, Symbol.iterator, { value: ${SEVENS} });`],
  ["by a defined getter", `Array.prototype.__defineGetter__(Symbol.iterator, function () { return ${SEVENS}; });`],
  ["in its next", `${NEXT}.next = ${ONCE};`],
  ["in its next by definition", `Object.defineProperty(${NEXT}, "next", { value: ${ONCE} });`],
  ["in its next by a defined getter", `${NEXT}.__defineGetter__("next", function () { return ${ONCE}; });`],
  ["in its next under a computed name", `${NEXT}["ne" + "xt"] = ${ONCE};`],
])(
  "a literal's elements come from an iterator replaced %s",
  (_name, source) => agrees(`${source} function f(a, b) { return a + "/" + b; } var out = f(...[1]) + f(...[1, 2]);`),
  600000,
);

it.each([
  [
    "a list whose class names constructor",
    `function C(v) { this.v = v; this.next = null; } C.prototype.constructor = C;
     var a = new C(1); a.next = new C(2); ${AREA} var out = k() + "," + a.next.v;`,
  ],
  [
    "a list beside a read prototype",
    `var a = { v: 1 }; a.next = { v: 2 }; var same = Object.getPrototypeOf(a) === Object.prototype;
     ${AREA} var out = k() + "," + a.next.v + same;`,
  ],
  [
    "a map filled by its own keys",
    `var m = { a: 0, b: 0 }, ks = Object.keys(m); for (var i = 0; i < ks.length; i++) m[ks[i]] = i;
     var same = Object.getPrototypeOf(m) === Object.prototype; ${AREA} var out = k() + "," + m.b + same;`,
  ],
])("counts a literal spread beside %s", (_name, source) => agrees(source), 600000);

it.each([
  ["a built key", `[]["val" + "ues"]()`],
  ["a stored key", `(function () { var k = "val"; k += "ues"; var v = [][k]; return v.call([]); })()`],
  ["a pattern's key", `(function () { var { ["val" + "ues"]: v } = []; return v.call([]); })()`],
  [
    "a listed name",
    `(function () {
       var names = Object.getOwnPropertyNames(Array.prototype);
       for (var i = 0; i < names.length; i++) if (names[i].length === 6 && names[i][0] === "v") return [][names[i]]();
     })()`,
  ],
  [
    "a listed symbol",
    `(function () {
       var keys = Reflect.ownKeys(Array.prototype);
       for (var i = 0; i < keys.length; i++)
         if (typeof keys[i] === "symbol" && typeof [][keys[i]] === "function") return [][keys[i]]();
     })()`,
  ],
  ["a descriptor", `Object.getOwnPropertyDescriptor(Array.prototype, "val" + "ues").value.call([])`],
  ["Reflect.get", `Reflect.get([], "val" + "ues").call([])`],
])(
  "asks an iterator replaced through %s",
  (_name, iterator) =>
    agrees(`Object.getPrototypeOf(${iterator}).next = function () { return { done: true }; };
    function pair(a, b) { return a + "/" + b; } var out = pair(...[1, 2]);`),
  600000,
);
