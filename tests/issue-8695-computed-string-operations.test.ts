// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8695 — a program whose only strings are computed (`String(n)`): their length and equality need the native string
// resources of the Prepared WasmGC module although no literal, concatenation or dynamic value asks for them.
import { expect, it } from "vitest";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";

async function run(
  body: string,
  argument: number,
  target: "standalone" | "linear" = "standalone",
  beside = "",
): Promise<number> {
  const files = { "entry.ts": `${beside} export function run(n: number): number { ${body} }` };
  const build = await compilePreparedBenchmark({ files, entry: "entry.ts" }, { target });
  if (!build.ok) throw new Error(build.error);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(build.binary as BufferSource));
  return (exports.run as (n: number) => number)(argument);
}

it.each([
  ["the length", "return String(n).length;", 12.5, 4],
  ["the length in a loop", "let s = 0; for (let i = 0; i < n; i++) s += String(i).length; return s;", 12, 14],
  ["the truth value, which reads the length", "return String(n) ? 1 : 0;", 0, 1],
  ["equality", "return String(n) === String(n + 1) ? 1 : 0;", 12, 0],
  ["equality of equal strings", "return String(n) === String(n + 0) ? 1 : 0;", 12, 1],
])("%s of a computed string in a program without a string literal", async (_label, body, argument, wanted) => {
  expect(await run(body, argument)).toBe(wanted);
});

it.each(["standalone", "linear"] as const)(
  "%s compiles a program whose only string is the parameter of a function that nothing calls",
  async (target) => {
    expect(await run("return n;", 3, target, "function len(s: string): number { return s.length; }")).toBe(3);
  },
);
