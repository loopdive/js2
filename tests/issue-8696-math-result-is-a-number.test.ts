// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8696 — on the Prepared WasmGC path the result of `Math`'s own numeric methods can be stored into a number. A
// function's result and a top-level variable that hold one keep the dynamic value, which has more operations.
import { expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { abortBodies, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const SLOW = 300_000;

/** `run(n)` of an untyped JS module, as the benchmarks compile one. */
async function run(source: string, argument: number): Promise<number> {
  const program = typedEntryProgram(`export ${source}`, [{ name: "run", arity: 1 }]);
  const build = await compilePreparedBenchmark(program, { target: "standalone" });
  if (!build.ok) throw new Error(build.error);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(build.binary as BufferSource));
  return (exports.run as (n: number) => number)(argument);
}

it.each([
  ["imul stored into its own operand", "function run(n) { let x = 5; x = Math.imul(x, n); return x; }", 7, 35],
  [
    "a hash loop",
    "function run(n) { let x = 2166136261; for (let i = 0; i < n; i++) { x ^= i; x = Math.imul(x, 16777619); } return x >>> 0; }",
    3,
    581859880,
  ],
  ["floor and max", "function run(n) { let x = 9; x = Math.floor(x / 2); x = Math.max(x, n); return x; }", 3, 4],
  [
    "a call stored through another local, which the function also returns",
    "function run(n) { let x = 1; const y = Math.abs(n); x = y; if (x > 5) return x; return y; }",
    -3,
    3,
  ],
])("%s", async (_label, source, argument, wanted) => {
  expect(await run(source, argument)).toBe(wanted);
});

it.each([
  [
    "a top-level variable, read before its store too, and a function result",
    `function half(v) { return Math.floor(v / 2); }
function early() { return typeof later; } var before = early(); var later = Math.sqrt(16);
var out = half(9) + ":" + before + ":" + later;`,
  ],
  [
    "a number or what a handler stores, where the argument's conversion throws",
    `function big(v) { var x = 1; try { x = Math.max(v, 3); } catch (e) { x = "threw"; } return x; }
var out = big(4) + ":" + big("5") + ":" + big({ valueOf: function () { throw 1; } });`,
  ],
  [
    "a method of `Math` that the program replaced answers what it answers",
    `Math.floor = function () { return "own"; };
var first = Math.floor(2.5); function second() { return Math.floor(2.5); }
var out = first + second();`,
  ],
])("%s", (_label, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), SLOW);

// Right before #8696 too: a number result has no contract beside another type, and a number variable has no members.
it.each([
  ["a string", `function label(v) { if (v < 0) return "neg"; return Math.round(v); }`],
  ["false", `function label(v) { if (v < 0) return false; return Math.round(v); }`],
  ["nothing", `function label(v) { if (v < 0) return; return Math.round(v); }`],
  ["a string in a conditional", `function label(v) { return v < 0 ? "big" : Math.floor(v); }`],
  ["a string after ||", `function label(v) { return Math.floor(v) || "zero"; }`],
  ["a string, through a local", `function label(v) { const y = Math.round(v); if (v < 0) return "neg"; return y; }`],
  [
    "a string, through a second function",
    `function inner(v) { return Math.floor(v); } function label(v) { if (v < 0) return "neg"; return inner(v); }`,
  ],
  ["a string in finally", `function label(v) { try { return Math.floor(v); } finally { return "fin"; } }`],
])(
  "a function that returns a Math result or %s",
  (_label, label) => printsAsNode(`${label} print(label(-1)); print(label(0.5)); print(label(2.6));`),
  SLOW,
);

it.each([
  ["JSON.stringify", `print(JSON.stringify(x));`],
  ["a member", `print(x.foo);`],
  ["an element", `print(x[0]);`],
  ["hasOwnProperty", `print(x.hasOwnProperty("a"));`],
  ["delete", `print(delete x.foo);`],
  ["for-of", `try { for (var k of x) print(k); } catch (e) { print(e.constructor.name); }`],
  ["a call", `function f() { try { x(); } catch (e) { return e.constructor.name; } } print(f());`],
  ["new", `function f() { try { new x(); } catch (e) { return e.constructor.name; } } print(f());`],
])(
  "a top-level variable that holds a Math result: %s",
  (_label, use) => printsAsNode(`var x = Math.max(3, 9); print(x); ${use}`),
  SLOW,
);

it(
  "the radix of a function's Math result, where the program names Number.prototype",
  () =>
    printsAsNode(`function clamp(v) { return Math.max(v, 3); } function f(v) { return clamp(v).toString(16); }
print(typeof Number.prototype.toString); print(f(255));`),
  SLOW,
);

const NO_BODY = "sin cos tan sinh cosh tanh asinh acosh atanh cbrt expm1 log1p log2 log10".split(" ");
it.each([
  ["stored", NO_BODY.map((name) => `function ${name}(v) { var s = 0; s = Math.${name}(v); return s; }`).join("\n")],
  ["beside a stored method that has one", `function wave(v) { var s = 0; s = Math.floor(v); return Math.sin(s); }`],
  ["unused", `function wave(v) { const y = Math.sin(v); return 1; } print(wave(2));`],
])(
  "a Math method without a body, %s, does not refuse the program",
  (_label, body) => printsAsNode(`${body}\nprint(Math.floor(2.5)); print("ran");`),
  SLOW,
);

it(
  "a function's Math result stored into a number is still refused",
  async () => {
    const source = `function g(n) { return Math.imul(n, 3); } function f(n) { var x = 1; x = g(n); return x; } f(4);`;
    expect(await abortBodies(source, runnerOptions())).toEqual([
      'f: ir/from-ast: assignment to "x" (f64) got dynamic in f',
    ]);
  },
  SLOW,
);
