// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * #8054 — every CI benchmark compiles on the Prepared whole-program path through one helper
 * (`src/benchmarks/prepared-compile.ts`). It runs wasm-opt itself (the Prepared path refuses `optimize`), checks the
 * module is host-free, and hands a harness either a binary or the refusal to record as a failed row.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type BenchmarkResult, runBenchmark } from "../benchmarks/harness.js";
import { buildHistory, generateMarkdown } from "../benchmarks/report.js";
import { mixedBenchmarks } from "../benchmarks/suites/mixed.js";
import {
  compilePreparedBenchmark,
  PREPARED_COMPILER_PATH,
  stripTypes,
  typedEntryProgram,
} from "../src/benchmarks/prepared-compile.js";

// A compiler crash is injected per test: compilePreparedBenchmark must turn it into a refusal, never a rejection.
const injected = vi.hoisted(() => ({ compileThrows: false, optimizeDeclinesFromPass: Infinity, optimizeCalls: 0 }));
vi.mock("../src/test262/test262-prepared-entry.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/test262/test262-prepared-entry.js")>();
  return {
    ...original,
    compileMulti: (...args: Parameters<typeof original.compileMulti>) => {
      if (injected.compileThrows) throw new Error("injected compiler crash\nat a second line");
      return original.compileMulti(...args);
    },
  };
});

// wasm-opt declining from a given pass on is injected the same way: a later decline must not leave a stale warning.
vi.mock("../src/optimize.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/optimize.js")>();
  return {
    ...original,
    optimizeBinaryAsync: async (...args: Parameters<typeof original.optimizeBinaryAsync>) => {
      if (injected.optimizeCalls++ >= injected.optimizeDeclinesFromPass) {
        return { binary: args[0], optimized: false, warning: "injected decline" };
      }
      return original.optimizeBinaryAsync(...args);
    },
  };
});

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
    const emitted = await compilePreparedBenchmark(typedEntryProgram(SUM, [{ name: "sum", arity: 1 }]), {
      target: "standalone",
    });
    if (!emitted.ok) throw new Error(emitted.error);
    expect(build.binary.length).toBeLessThan(emitted.binary.length);
    expect((await exportsOf(build.binary)).sum!(1000)).toBe(499500);
  }, 60_000);

  it("reports an optimized binary with no warning when only a later wasm-opt pass declines", async () => {
    const program = typedEntryProgram(SUM, [{ name: "sum", arity: 1 }]);
    try {
      injected.optimizeCalls = 0;
      injected.optimizeDeclinesFromPass = 1;
      const later = await compilePreparedBenchmark(program, {
        target: "standalone",
        optimizeLevel: 4,
        optimizePasses: 3,
      });
      expect(later).toMatchObject({ ok: true, optimized: true });
      expect(later.ok && later.optimizeWarning).toBeUndefined();

      injected.optimizeCalls = 0;
      injected.optimizeDeclinesFromPass = 0;
      const first = await compilePreparedBenchmark(program, {
        target: "standalone",
        optimizeLevel: 4,
        optimizePasses: 3,
      });
      expect(first).toMatchObject({ ok: true, optimized: false, optimizeWarning: "injected decline" });
    } finally {
      injected.optimizeDeclinesFromPass = Infinity;
    }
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
    const js = `export function bench() { var x = 1; { let x = 2; x++; } return x; }\n`;
    const build = await compilePreparedBenchmark(typedEntryProgram(js, [{ name: "bench", arity: 0 }]), {
      target: "standalone",
    });
    expect(build).toMatchObject({ ok: false, stage: "abort-body" });
    if (build.ok) return;
    expect(build.error).toMatch(/^1 abort body\(ies\): bench: .*redeclaration of 'x'/);
  }, 60_000);
});

describe("#8054 a compile that throws is a failed row, not a dead run", () => {
  it("returns stage threw with the first line of the message", async () => {
    injected.compileThrows = true;
    try {
      const build = await compilePreparedBenchmark(typedEntryProgram(SUM, [{ name: "sum", arity: 1 }]), {
        target: "standalone",
      });
      expect(build).toMatchObject({ ok: false, stage: "threw", error: "injected compiler crash" });
    } finally {
      injected.compileThrows = false;
    }
  });

  it("records the throw on every Wasm lane, keeps the run going and leaves the exit code alone", async () => {
    const exitCode = process.exitCode;
    injected.compileThrows = true;
    try {
      const results = await runBenchmark({
        name: "inject/throw",
        source: "export function run(): number { return 7; }",
        js: () => 7,
        iterations: 1,
        warmup: 1,
      });
      expect(results.map((r) => r.strategy)).toEqual(["js", "gc-native", "linear-memory"]);
      for (const row of results.slice(1)) {
        expect(row).toMatchObject({
          status: "failed",
          failedPhase: "setup",
          error: "threw: injected compiler crash",
          compilerPath: PREPARED_COMPILER_PATH,
        });
      }
    } finally {
      injected.compileThrows = false;
    }
    expect(process.exitCode).toBe(exitCode);
  });
});

describe("#8054 a workload whose result Number(...) would coerce", () => {
  it("fails the Wasm lanes instead of comparing a coerced value", async () => {
    const results = await runBenchmark({
      name: "inject/string-result",
      source: 'export function run() { return "4" + "2"; }',
      js: () => 42,
      iterations: 1,
      warmup: 1,
      // Linear refuses Number(string) today; standalone compiles it, and Number("42") would equal the JS 42.
      skip: ["linear-memory"],
    });
    expect(results[1]).toMatchObject({
      strategy: "gc-native",
      status: "failed",
      failedPhase: "setup",
      error: "JS source check: run() returns a string, which the typed entry would coerce with Number(...)",
    });
  }, 60_000);

  it("runs the JS workload for that check once per source, not once per Wasm lane or run", async () => {
    const counter = globalThis as { __issue8054Checks?: number };
    counter.__issue8054Checks = undefined;
    const def = {
      name: "inject/counted-check",
      source:
        "export function run() { const g: any = globalThis; " +
        'g.__issue8054Checks = Number(g.__issue8054Checks || 0) + 1; return "4" + "2"; }',
      js: () => 42,
      iterations: 1,
      warmup: 1,
      skip: ["linear-memory" as const],
    };
    for (let run = 0; run < 2; run++) {
      const results = await runBenchmark(def);
      expect(results[1]!.error).toMatch(/^JS source check: /);
    }
    expect(counter.__issue8054Checks).toBe(1);
  }, 60_000);
});

describe("#8054 published report and history", () => {
  const measured = (strategy: BenchmarkResult["strategy"], medianMs: number): BenchmarkResult => ({
    name: "b",
    strategy,
    iterations: 1,
    batchSize: 1,
    totalMs: medianMs,
    avgMs: medianMs,
    medianMs,
    p95Ms: medianMs,
    ...(strategy === "js" ? {} : { compilerPath: PREPARED_COMPILER_PATH, compileMs: 12, optimizeMs: 34 }),
  });

  it("publishes the Prepared compile and wasm-opt as separate columns", () => {
    const md = generateMarkdown([measured("js", 1), measured("gc-native", 2)]);
    expect(md).toContain("| Benchmark | GC-native compile | GC-native wasm-opt | Linear compile | Linear wasm-opt |");
    expect(md).toContain("| b | 12.00ms | 34.00ms | — | — |");
  });

  it("labels each history point with the compile path of its Wasm series", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "issue-8054-history-"));
    try {
      writeFileSync(
        resolve(dir, "history.json"),
        JSON.stringify([{ timestamp: "2026-11-01T00:00:00.000Z", benchmarks: { b: { js: 1, "gc-native": 0.2 } } }]),
      );
      writeFileSync(
        resolve(dir, "2026-12-16T00-00-00-000Z.json"),
        JSON.stringify([measured("js", 1), measured("gc-native", 2)]),
      );
      buildHistory(dir);
      const history = JSON.parse(readFileSync(resolve(dir, "history.json"), "utf8"));
      expect(history[0].compilerPaths).toBeUndefined();
      expect(history[1]).toEqual({
        timestamp: "2026-12-16T00:00:00.000Z",
        benchmarks: { b: { js: 1, "gc-native": 2 } },
        compilerPaths: { "gc-native": PREPARED_COMPILER_PATH },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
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

describe("#8054 benchmarks/run.ts CLI", () => {
  it("rejects a strategy the harness does not measure instead of compiling it with no target", () => {
    const run = spawnSync(process.execPath, ["--import", "tsx", "benchmarks/run.ts", "--strategy", "js,host-call"], {
      cwd: resolve(import.meta.dirname, ".."),
      encoding: "utf8",
    });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("Unknown strategy: host-call (known: js, gc-native, linear-memory)");
  }, 60_000);
});
