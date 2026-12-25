// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9299) Async functions that a program exports, with `ir: true` on both backends. */
import { expect, it } from "vitest";
import { compile } from "../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";

const SOURCE = `
async function twice(value: number): Promise<number> { await null; return value * 2; }
export async function sum(values: number[]): Promise<number> {
  let total = 0;
  for (const value of await Promise.all(values.map((entry) => twice(entry)))) total += value;
  return total;
}
export async function greet(name: string): Promise<string> { return "hello " + name; }
export async function untyped(a, b) { return a + (await b); }
export async function nothing(): Promise<void> {}
export default async function (): Promise<number> { throw new RangeError("too far"); }
`;

it.each(["standalone", "linear"] as const)(
  "answers a promise to the host on %s",
  async (target) => {
    const result = await compile(SOURCE, { ir: true, target, fileName: "program.ts", skipSemanticDiagnostics: true });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, buildCompiledImports(result));
    const api = wrapCompiledExports(result, instance) as Record<string, (...args: unknown[]) => Promise<unknown>>;
    expect(api.sum!([1, 2, 3])).toBeInstanceOf(Promise);
    expect(await api.sum!([1, 2, 3])).toBe(12);
    expect(await api.greet!("you")).toBe("hello you");
    expect(await api.untyped!(1, 2)).toBe(3);
    expect(await api.nothing!()).toBeUndefined();
    await expect(api.default!()).rejects.toThrow(new RangeError("too far"));
  },
  240_000,
);
