// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8532) A spread argument in a call of a built-in method, of a built-in static and of a function declaration.
import { expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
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
])("a built-in: %s", (_name, source) => agrees(source), 600000);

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
  [
    "a literal of another length",
    `function f(a, b = 5) { return a + "/" + b + arguments.length; } function r(a, ...x) { return a + x.join(); }
     var out = f(...[1]) + f(...[]) + f(...[1, 2, 3], 4) + r(...[1, 2, 3]) + r(0, ...[], 7);`,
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
])("a function: %s", (_name, source) => agrees(source), 600000);

it("evaluates each argument once and in order", async () => {
  await agrees(`
    var log = []; function n(x) { log.push(x); return x; }
    var a = [0]; a.push(n(1), ...(n("s"), [2, 3]), n(4), ...[n(5)]);
    var out = Math.max(n(6), ...[n(7)], n(8)) + log.join() + a.join();`);
}, 600000);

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
}, 600000);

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
    out = out.join() + a.join() + count(...[1]) + count(...many) + Math.max(...many);`);
}, 600000);

/** `run()` of `entry.ts`, or of the JS `driver` where given. */
const run = async (files: Record<string, string>, driver?: string): Promise<unknown> => {
  const entry = driver === undefined ? undefined : typedEntryProgram(driver, [{ name: "run", arity: 0 }]);
  const program = { entry: "entry.ts", ...entry, files: { ...entry?.files, ...files } };
  const compiled = await compilePreparedBenchmark(program, { target: "standalone" });
  if (!compiled.ok) throw new Error(compiled.error);
  const exports = (await WebAssembly.instantiate(compiled.binary, {})).instance.exports as Record<string, () => number>;
  exports.__module_init?.();
  return exports.run!();
};

it("counts a literal's elements in a call of a typed function", async () => {
  const add = "function add(a: number, b: number): number { return a * 10 + b; }";
  const call = "export function run(): number { return add(...[1, 2]) + add(3, ...[4]); }";
  expect(await run({ "entry.ts": `${add} ${call}` })).toBe(46);
}, 600000);

it("calls an imported function and a namespace's member", async () => {
  const pkg = "export let z = 1; z = z + 1; export function f(a, b) { return a * 10 + b; }";
  const driver = `import { f } from "./pkg.mjs"; import * as ns from "./pkg.mjs"; let q = 1; q = q + 1;
    export function run() { const xs = [1, 2]; return f(...xs) + ns.f(...[3, 4]) + ns.f(...xs); }`;
  expect(await run({ "pkg.mjs": pkg }, driver)).toBe(58);
}, 600000);

it("answers a result of two types, imported or never called", async () => {
  const pkg = `export function f(n) { if (n < 0) return "neg"; if (n === 0) return 4; return f(n - 1); }
    export function idle(n) { if (n < 0) return false; if (n === 0) return 4; return idle(n - 1); }`;
  const driver = `import { f } from "./pkg.mjs"; let q = 1; q = q + 1; export function run() { return f(2) + q; }`;
  expect(await run({ "pkg.mjs": pkg }, driver)).toBe(6);
}, 600000);

it("calls an internal TypeScript declaration by name and through its namespace", async () => {
  const typed = "export function g(a: number, b: number): number { return 10 * a + b; }";
  const driver = `import * as ns from "./typed.ts"; import { g } from "./typed.ts";
    export function run() { const xs = [1, 2]; return ns.g(...xs) + g(...xs) + ns.g(...[3, 4]); }`;
  expect(await run({ "typed.ts": typed }, driver)).toBe(58);
}, 600000);

// Internal number annotations are erased. A fixed-width declaration retains its typed calling convention.
it.each(["ns.g", "g"])(
  "refuses only the function that spreads into fixed-width parameters of %s",
  async (callee) => {
    const typed = "type i32 = number; export function g(a: i32, b: i32): i32 { return a - b; }";
    const driver = `import * as ns from "./typed.ts"; import { g } from "./typed.ts";
      function all(xs) { return ${callee}(...xs); }
      export function run() { return all([1, 2]) + ns.g(...[3, 2]) + g(3, 2); }`;
    await expect(run({ "typed.ts": typed }, driver)).rejects.toThrow(/^1 abort body\(ies\): all: .*spread argument/);
  },
  600000,
);

// (#8855) A program with no top-level statements still installs the realm's caller at startup.
it.each([
  ["a call", "return Math.max(...[1, 2]);", 2],
  [
    "`new`",
    `class A { constructor(...x: any[]) {} } const xs = [1]; return typeof new A(...xs) === "object" ? 1 : 0;`,
    1,
  ],
  [
    "`super(…)`",
    `class A { constructor(...x: any[]) {} } class B extends A { constructor(xs: any[]) { super(...xs); } }
     return typeof new B([1]) === "object" ? 1 : 0;`,
    1,
  ],
])(
  "spreads in %s in a program without top-level code",
  async (_name, body, expected) => {
    expect(await run({ "entry.ts": `export function run(): number { ${body} }` })).toBe(expected);
  },
  600000,
);
