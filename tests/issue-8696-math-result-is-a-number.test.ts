// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8696 — on the Prepared WasmGC path the result of `Math`'s own numeric methods is a number wherever it is stored,
// not a value that may be the dynamic one.
import { expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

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
    "a call stored through another local",
    "function run(n) { let x = 1; const y = Math.abs(n); x = y; return x; }",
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
