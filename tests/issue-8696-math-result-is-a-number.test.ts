// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8696 — on the Prepared WasmGC path the result of `Math`'s own numeric methods is a number: it can be stored into one,
// it may share a function's result with other types, and it is not returned as a string.
import { expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import {
  abortBodies,
  agreesWithNode,
  freshRealmOut,
  preparedOptions,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";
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
  [
    "a function's Math result",
    "function run(n) { var x = 1; x = g(n); return x; }\nfunction g(v) { return Math.imul(v, 3); }",
    4,
    12,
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

// A number has the operations of the dynamic value: its receiver is boxed.
it.each([
  ["JSON.stringify", `print(JSON.stringify(x));`],
  ["a member", `print(x.foo);`],
  ["a store", `x.foo = 1; print(x.foo);`],
  ["an element", `print(x[0]);`],
  ["hasOwnProperty", `print(x.hasOwnProperty("a"));`],
  ["delete", `print(delete x.foo);`],
  ["for-of", `try { for (var k of x) print(k); } catch (e) { print(e.constructor.name); }`],
  ["a call", `function f() { try { x(); } catch (e) { return e.constructor.name; } } print(f());`],
  ["new", `function f() { try { new x(); } catch (e) { return e.constructor.name; } } print(f());`],
  [
    "a call and new at top level",
    `try { x(); } catch (e) { print("call"); } try { new x(); } catch (e) { print("new"); }`,
  ],
])(
  "a top-level variable that holds a Math result: %s",
  (_label, use) => printsAsNode(`var x = Math.max(3, 9); print(x); ${use}`),
  SLOW,
);

it(
  "a string constant and a Boolean have them too",
  () =>
    printsAsNode(`function f() { const s = "ab"; print(s[0]); print(s.hasOwnProperty("a")); print(JSON.stringify(s)); }
f(); var yes = 1 < 2; print(JSON.stringify(yes)); print(yes.foo);`),
  SLOW,
);

it(
  "the radix of a function's Math result, where the program names Number.prototype",
  () =>
    printsAsNode(`function clamp(v) { return Math.max(v, 3); } function f(v) { return clamp(v).toString(16); }
print(typeof Number.prototype.toString); print(f(255));`),
  SLOW,
);

it(
  "a Math method without a body, unused, does not refuse the program",
  () => printsAsNode(`function wave(v) { const y = Math.sin(v); return 1; } print(wave(2)); print("ran");`),
  SLOW,
);

const typed = (result: string, body: string) => `function label(v: any): ${result} { ${body} }
export function run(n: number): number { return n < 0 ? String(label(n)).length : n + 1; }`;
it.each([
  ["a Math result as a string", "string", "return Math.floor(v) as any;"],
  ["a Math result as a string, through a local", "string", "const y = Math.floor(v); return y as unknown as string;"],
  ["a Math result as a Boolean", "boolean", "return (Math.floor(v) as any);"],
  ["a literal as a string", "string", "return 2 as any;"],
  ["a length as a string", "string", `return "abc".length as any;`],
])(
  "an assertion that returns %s refuses the function, not the program",
  async (_label, result, body) => {
    expect(await abortBodies(typed(result, body), { ...preparedOptions(), fileName: "test.ts" })).toEqual([
      `label: a number flows into ${result} without a conversion (ReturnStatement)`,
    ]);
  },
  SLOW,
);

it(
  "an assertion that returns a Math result as a number is no mismatch",
  async () => {
    const source = typed("number", "return Math.floor(v) as any;");
    expect(await abortBodies(source, { ...preparedOptions(), fileName: "test.ts" })).toEqual([]);
  },
  SLOW,
);
