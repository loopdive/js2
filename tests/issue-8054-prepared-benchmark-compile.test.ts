// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * #8054 — every CI benchmark compiles on the Prepared whole-program path through one helper
 * (`src/benchmarks/prepared-compile.ts`). It runs wasm-opt itself (the Prepared path refuses `optimize`), checks the
 * module is host-free, and hands a harness either a binary or the refusal to record as a failed row.
 */

import { describe, expect, it } from "vitest";
import { runBenchmark } from "../benchmarks/harness.js";
import { mixedBenchmarks } from "../benchmarks/suites/mixed.js";
import {
  compilePreparedBenchmark,
  PREPARED_COMPILER_PATH,
  stripTypes,
  typedEntryProgram,
} from "../src/benchmarks/prepared-compile.js";

const SUM = `export function sum(n) {
  let total = 0;
  for (let i = 0; i < n; i++) total = (total + i) | 0;
  return total;
}
`;

async function exportsOf(binary: Uint8Array): Promise<Record<string, Function>> {
  const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
  const exports = instance.exports as Record<string, Function>;
  exports.__module_init?.();
  return exports;
}

describe("#8054 typedEntryProgram", () => {
  it("puts the JS workload behind a typed entry with number parameters and a Number(...) result", () => {
    const program = typedEntryProgram(SUM, [{ name: "sum", arity: 1 }]);
    expect(program.entry).toBe("entry.ts");
    expect(program.files["bench.mjs"]).toBe(SUM);
    expect(program.files["entry.ts"]).toBe(
      `import { sum as __body0 } from "./bench.mjs";\n` +
        `export function sum(p0: number): number {\n  return Number(__body0(p0));\n}\n`,
    );
  });

  it("strips TypeScript to the ECMAScript module it denotes", () => {
    expect(stripTypes("export function f(x: number): number { return x; }")).toContain("export function f(x) {");
  });
});

describe("#8054 compilePreparedBenchmark", () => {
  it.each(["standalone", "linear"] as const)(
    "compiles a JS workload host-free on %s and the export computes the JS value",
    async (target) => {
      const build = await compilePreparedBenchmark(typedEntryProgram(SUM, [{ name: "sum", arity: 1 }]), { target });
      expect(build).toMatchObject({
        ok: true,
        compilerPath: PREPARED_COMPILER_PATH,
        target,
        optimized: false,
      });
      if (!build.ok) return;
      expect(WebAssembly.Module.imports(new WebAssembly.Module(build.binary as BufferSource))).toEqual([]);
      expect((await exportsOf(build.binary)).sum!(1000)).toBe(499500);
    },
    60_000,
  );

  it("runs wasm-opt on the emitted binary, which the Prepared path refuses to do itself", async () => {
    const build = await compilePreparedBenchmark(typedEntryProgram(SUM, [{ name: "sum", arity: 1 }]), {
      target: "standalone",
      optimizeLevel: 4,
      optimizePasses: 4,
    });
    expect(build.ok).toBe(true);
    if (!build.ok) return;
    expect(build.optimized).toBe(true);
    expect(build.binary.length).toBeLessThan(build.unoptimizedBytes);
    expect((await exportsOf(build.binary)).sum!(1000)).toBe(499500);
  }, 60_000);

  it("returns the refusal instead of a binary when the Prepared path refuses the program", async () => {
    const js = `export const enabled = true;\n${SUM}`;
    const build = await compilePreparedBenchmark(typedEntryProgram(js, [{ name: "sum", arity: 1 }]), {
      target: "standalone",
    });
    expect(build).toMatchObject({
      ok: false,
      stage: "refused",
      compilerPath: PREPARED_COMPILER_PATH,
    });
    if (build.ok) return;
    expect(build.error).toContain("top-level global storage");
  }, 60_000);

  it("treats a function body the path could not lower as a refusal and names it", async () => {
    const js = `export function bench() { return document.title.length; }\n`;
    const build = await compilePreparedBenchmark(typedEntryProgram(js, [{ name: "bench", arity: 0 }]), {
      target: "standalone",
    });
    expect(build).toMatchObject({ ok: false, stage: "abort-body" });
    if (build.ok) return;
    expect(build.error).toMatch(/^1 abort body\(ies\): bench: .*"document" is not in scope/);
  }, 60_000);
});

describe("#8054 benchmarks/run.ts lanes", () => {
  it("measures gc-native and linear-memory on the Prepared path and names it on every Wasm row", async () => {
    const def = {
      ...mixedBenchmarks.find((d) => d.name === "mixed/fibonacci")!,
      iterations: 2,
      warmup: 1,
    };
    const results = await runBenchmark(def);
    expect(results.map((r) => r.strategy)).toEqual(["js", "gc-native", "linear-memory"]);
    expect(results[0]!.compilerPath).toBeUndefined();
    for (const row of results.slice(1)) expect(row.compilerPath).toBe(PREPARED_COMPILER_PATH);
    // gc-native measures; linear refuses today and records the refusal (#3904) rather than dropping the row.
    expect(results[1]!.status).toBeUndefined();
    expect(results[1]!.medianMs).toBeGreaterThan(0);
    expect(results[2]).toMatchObject({
      status: "failed",
      failedPhase: "setup",
    });
    expect(results[2]!.error).toMatch(/^refused: /);
  }, 120_000);
});
