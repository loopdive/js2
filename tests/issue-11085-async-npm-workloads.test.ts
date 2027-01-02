// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#11085) A workload that answers promises is timed until its last call has settled, in Node and in js2.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { measureCold } from "../benchmarks/cold/measure.mjs";
import { measureStandalonePerf, packageBatch } from "../scripts/lib/npm-compat-perf.mjs";
import { buildNativeBenchmark, runNativeBenchmark } from "../src/benchmarks/native-program.js";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import {
  batchOf,
  buildNpmCompatPerfDriver,
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
  NPM_COMPAT_PERF_RESULT_EXPORT,
} from "./dogfood/npm-compat-perf-specs.mjs";
import { workload } from "./dogfood/workloads/workload.mjs";

const PACKAGE = "export async function count(text) { await null; return text.length; }";
const SAMPLES = ["a", "bcd", "ef"];

function driverProgram(start: any) {
  const spec = workload("count", SAMPLES, start, { names: ["count"], isAsync: true });
  const program = typedEntryProgram(buildNpmCompatPerfDriver(spec, "./package.mjs", "standalone-dynamic"), [
    { name: NPM_COMPAT_PERF_BENCHMARK_EXPORT, arity: 2 },
    { name: NPM_COMPAT_PERF_RESULT_EXPORT, arity: 0, runsJobs: true },
  ]);
  return { ...program, files: { ...program.files, "package.mjs": PACKAGE } };
}

async function compiled(start: any, target: "standalone" | "linear") {
  const build = await compilePreparedBenchmark(driverProgram(start), { target, optimizeLevel: 0 });
  if (!build.ok) throw new Error(build.error);
  return build.binary;
}

async function batch(start: any, target: "standalone" | "linear") {
  const { instance } = await WebAssembly.instantiate(await compiled(start, target), {});
  (instance.exports.__module_init as undefined | (() => void))?.();
  return batchOf(instance.exports);
}

const twice =
  ({ count }: any) =>
  async (text: string) =>
    (await count(text)) * 2;

describe("#11085 npm workloads that answer promises", () => {
  it.each(["standalone", "linear"] as const)("gives the settled result of the batch on %s", async (target) => {
    const run = await batch(twice, target);
    expect([0, 1, 2].map((seed) => run(1, seed))).toEqual([2, 6, 4]);
    // The calls of one batch run one after the other, each with its own input.
    expect(run(3, 0)).toBe(12);
  });

  it("does not take a rejected call for a result", async () => {
    const run = await batch(
      ({ count }: any) =>
        async (text: string) => {
          if ((await count(text)) === 3) throw new RangeError("no");
          return 1;
        },
      "standalone",
    );
    expect(run(1, 0)).toBe(1);
    expect(() => run(1, 1)).toThrow();
    expect(run(1, 2)).toBe(1);
  });

  it("gives the same result in a native program", async () => {
    const folder = mkdtempSync(join(tmpdir(), "js2-11085-"));
    try {
      const program = join(folder, "program");
      buildNativeBenchmark(await compiled(twice, "linear"), program, {
        entry: NPM_COMPAT_PERF_BENCHMARK_EXPORT,
        takesNumber: true,
        takesSeed: true,
        settled: NPM_COMPAT_PERF_RESULT_EXPORT,
      });
      expect(Number(runNativeBenchmark(program, { argument: 3, seed: 0 }).result)).toBe(12);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("waits for the result in a cold run of both programs", async () => {
    const binary = await compiled(twice, "standalone");
    // `measureCold` throws when the two programs disagree.
    const call = {
      entry: NPM_COMPAT_PERF_BENCHMARK_EXPORT,
      args: [3, 0],
      settled: NPM_COMPAT_PERF_RESULT_EXPORT,
    };
    const { js, builds } = await measureCold(driverProgram(twice), [binary], call, 1);
    expect(js.steps.cold).toBeGreaterThan(0);
    expect(builds[0].steps.cold).toBeGreaterThan(0);
  });

  it("times a batch in Node until its last call has settled", async () => {
    const turn = () => new Promise((resolve) => setTimeout(resolve, 2));
    const node = packageBatch(() => turn().then(() => 1), 0, true);
    const timing = { calibrationMs: 1, targetMs: 1, warmupRounds: 0, measuredRounds: 1 };
    const result = await measureStandalonePerf("wait", (calls: number) => calls, node, timing);
    expect(result).toMatchObject({ status: "measured" });
    expect(result.nodeUs).toBeGreaterThan(1000);
  });

  it("awaits each call of the batch in Node", async () => {
    const operation = async (seed: number, index: number) => seed * 10 + index;
    expect(await packageBatch(operation, 2, true)(3)).toBe(63);
  });
});
