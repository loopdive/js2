// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10176) The linear memory lanes of the benchmarks go through LLVM.
import { describe, expect, it } from "vitest";

import {
  compilePreparedBenchmark,
  LINEAR_COMPILE,
  optimizeBenchmark,
  typedEntryProgram,
} from "../src/benchmarks/prepared-compile.js";
import { groupsFor, kernels } from "../website/components/benchmark-programs.js";

/** LLVM replaces this loop by a formula, js2 and wasm-opt keep it. */
const TRIANGLE = `export function run(n) {
  let sum = 0;
  for (let i = 0; i < (n | 0); i++) sum = (sum + i) | 0;
  return sum;
}`;

async function built(source: string, options: Parameters<typeof compilePreparedBenchmark>[1]) {
  const build = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "run", arity: 1 }]), options);
  if (!build.ok) throw new Error(build.error);
  return build.binary;
}

describe("linear memory benchmarks", () => {
  it("are optimized by LLVM and compute the same", async () => {
    const [plain, llvm] = await Promise.all(
      [{ target: "linear" } as const, LINEAR_COMPILE].map((options) => built(TRIANGLE, options)),
    );
    expect(Buffer.from(llvm!).equals(plain!)).toBe(false);
    for (const binary of [plain!, llvm!]) {
      const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
      expect((instance.exports.run as (n: number) => number)(1000)).toBe(499500);
    }
  });

  it("keep js2's own code for a program that exchanges data with a page", async () => {
    const emitted = new TextEncoder().encode("not a module, so LLVM would refuse it");
    const { binary } = await optimizeBenchmark(emitted, { ...LINEAR_COMPILE, usesPage: true });
    expect(binary).toBe(emitted);
  });
});

describe("the kernels on the benchmark page", () => {
  const row = (id: string, times: object) => ({ path: `examples/benchmarks/${id}.ts`, jsUs: 8, wasmUs: 4, ...times });

  it("show linear memory, or why it has no time", () => {
    const rows = [row("fib", { linearUs: 2 }), row("loop", { linearProblem: "no loop left" })];
    const [{ programs }] = groupsFor({ target: "linear", engine: "v8" }, kernels([rows, rows]));
    const lanes = Object.fromEntries(programs.map(({ name, lanes: [lane] }: any) => [name, lane]));
    expect(lanes["fib(30)"]).toMatchObject({ warm: 4, cold: 4 });
    expect(lanes["Sum of 1 million integers"]).toMatchObject({ warm: null, problem: "no loop left" });
  });
});
