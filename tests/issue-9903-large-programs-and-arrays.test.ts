// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9903 — linear memory: what the compiler knows about the calls of a large program stays small, and arrays of small
// elements are as long as on WasmGC.

import { expect, it } from "vitest";
import { CallGraph, mayReach } from "../src/backend/linear/call-graph.js";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { createEmptyModule } from "../src/ir/types.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { neutralProgram } from "../src/wasm/physical/neutral-program.js";

/** A program whose function at `index` calls those that `callees` names. */
function programOf(callees: readonly (readonly number[])[]) {
  const program = neutralProgram(createEmptyModule());
  const calls = (targets: readonly number[]): NeutralInstr[] => targets.map((funcIdx) => ({ op: "call", funcIdx }));
  const functions = callees.map((targets, index) => ({
    name: `f${index}`,
    typeIdx: 0,
    locals: [],
    exported: false,
    body: calls(targets),
  }));
  return { ...program, functions };
}

it("finds the callers of a function in a program of many functions", () => {
  // Each function calls the next but one: the even ones lead to 98, the odd ones to 99.
  const graph = new CallGraph(programOf(Array.from({ length: 100 }, (_, index) => (index < 98 ? [index + 2] : []))));
  const all = Array.from({ length: 100 }, (_, index) => index);
  const callers = graph.reaching([98]);
  expect(all.filter((index) => callers.has(index))).toEqual(all.filter((index) => index % 2 === 0));
  const behind = graph.reaching([98], new Set([64]));
  expect(all.filter((index) => behind.has(index))).toEqual(all.filter((index) => index % 2 === 0 && index > 64));
  const [callsThree, callsAny] = [
    { functions: new Set([3]), any: false },
    { functions: new Set<number>(), any: true },
  ];
  expect([callsThree, callsAny].map((calls) => mayReach(calls, callers))).toEqual([false, true]);
  expect([callsThree, callsAny].map((calls) => mayReach(calls, graph.reaching([])))).toEqual([false, false]);
});

const LARGE: Record<string, string> = {
  bytes: "const a = new Uint8Array(300000000); a[299999999] = 7; return a[299999999] + a.length;",
  "numbers of 16 bits": "const a = new Uint16Array(300000000); a[299999999] = 700; return a[299999999] + a.length;",
  "a text": 'const s = "xy".repeat(140000000); return s.length + s.charCodeAt(279999999);',
};
/** What `body` answers on linear memory. */
async function answerOf(body: string): Promise<number> {
  const source = typedEntryProgram(`export function run() { ${body} }`, [{ name: "run", arity: 0 }]);
  const result = await compilePreparedBenchmark(source, { target: "linear" });
  if (!result.ok) throw new Error(result.error);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource), {});
  return (exports.run as () => number)();
}
for (const [name, body] of Object.entries(LARGE))
  it(`holds more than 2 ** 28 elements on linear memory: ${name}`, async () => {
    expect(await answerOf(body)).toBe(new Function(body)());
  });

it("makes no text that is longer than an engine's", async () => {
  // An engine throws where it joins the texts, js2 stops where it reads them (#9903, "Not covered").
  const joined = 'let s = "ab"; while (s.length < 2 ** 29) s += s; return s.charCodeAt(5);';
  await expect(answerOf(joined)).rejects.toThrow(WebAssembly.RuntimeError);
});
