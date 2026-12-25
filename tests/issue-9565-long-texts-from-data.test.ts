// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";

async function build(text: string, optimizeLevel?: 3) {
  const program = typedEntryProgram(
    `let calls = 0; export function run() { const text = ${JSON.stringify(text)}; return text.length + text.charCodeAt(calls++); }`,
    [{ name: "run", arity: 0 }],
  );
  const built = await compilePreparedBenchmark(program, { target: "standalone", optimizeLevel });
  if (!built.ok) throw new Error(built.error);
  return Buffer.from(built.binary);
}
const LONG = "a text that is long enough to be data and not one instruction for each of its characters. ".repeat(3);

it.each([undefined, 3] as const)("keeps a long text as data, with wasm-opt level %s", async (level) => {
  const binary = await build(LONG, level);
  expect(binary.includes(Buffer.from(LONG, "utf16le"))).toBe(true);
  const { run } = new WebAssembly.Instance(new WebAssembly.Module(binary)).exports as { run: () => number };
  for (let call = 0; call < 5; call++) expect(run()).toBe(LONG.length + LONG.charCodeAt(call));
});
