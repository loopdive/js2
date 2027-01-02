// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9435) Cold times of the benchmarks, and the rows the website builds from the published files.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { measureCold, medianRun } from "../benchmarks/cold/measure.mjs";
import { publishedOctane } from "../benchmarks/octane/publish.mjs";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { medians, nearV8, SERIES } from "../website/components/benchmark-speed-data.js";

const read = (path: string) => readFileSync(join(import.meta.dirname, "..", path), "utf8");

describe("cold runs", () => {
  const program = typedEntryProgram("export function run(n) { return n * 2; }", [{ name: "run", arity: 1 }]);
  const wrongProgram = typedEntryProgram("export function run(n) { return n * 3; }", [{ name: "run", arity: 1 }]);

  it("times the script and the module, and rejects a wrong result", async () => {
    const build = await compilePreparedBenchmark(program, { target: "standalone" });
    if (!build.ok) throw new Error(build.error);
    const { js, builds } = await measureCold(program, [build.binary], { entry: "run", args: [21] }, 1);
    for (const { us, steps } of [js, ...builds]) {
      expect(Math.min(steps.startup, steps.init, steps.cold)).toBeGreaterThan(0);
      expect(steps.startup + steps.init + steps.cold).toBe(us);
    }
    await expect(measureCold(wrongProgram, [build.binary], { entry: "run", args: [21] }, 1)).rejects.toThrow(
      "cold runs disagree: wasm returned 42, not 63",
    );
  });

  it("(#11078) keeps the steps of the run with the median time, so that they add up to it", () => {
    const runs = [
      { startup: 1, init: 1, cold: 9 },
      { startup: 5, init: 0, cold: 5 },
      { startup: 2, init: 9, cold: 1 },
    ];
    expect(medianRun(runs)).toEqual({ us: 11, steps: runs[0] });
    const slow = { startup: 3, init: 2, cold: 16 };
    expect(medianRun([slow, runs[0]])).toEqual({
      us: 16,
      steps: {
        startup: (runs[0].startup + 3) / 2,
        init: (runs[0].init + 2) / 2,
        cold: (runs[0].cold + 16) / 2,
      },
    });
  });
});

describe("published Octane series", () => {
  it("refuses a run that left programs out", () => {
    expect(() => publishedOctane({ rows: [] }, { programs: [] })).toThrow("left programs out");
  });
});

describe("rows of the website", () => {
  const rows = [
    { program: "a", build: "WasmGC", warm: 0.4, cold: 0.2, first: 0.02, baselineCold: 0.1 },
    { program: "a", build: "Linear memory", warm: 0.5, cold: null },
    { program: "b", build: "WasmGC", warm: 0.1, cold: 0.1, first: 0.03, baselineCold: 0.3 },
    { program: "c", build: "WasmGC", warm: null, cold: null, problem: "Does not run yet" },
    { program: "d", build: "WasmGC", warm: 2, cold: 0.6, first: 0.12, baselineCold: 0.2 },
  ];

  it("lists the programs that a build brings near V8, each with all its builds", () => {
    expect(nearV8(rows).map(({ program, build }) => [program, build])).toEqual([
      ["d", "WasmGC"],
      ["a", "WasmGC"],
      ["a", "Linear memory"],
    ]);
  });

  it("takes medians per build over the programs that ran", () => {
    expect(medians(rows)).toMatchObject([
      { program: "Median of 3 programs", build: "WasmGC", warm: 0.4, cold: 0.2, first: 0.03, baselineCold: 0.15 },
      { program: "One program", build: "Linear memory", warm: 0.5, cold: null },
    ]);
  });

  it.each(["acorn", "npm", "small", "wasmtime"] as const)("reads the published %s file", (series) => {
    const { file, rows: toRows } = SERIES[series];
    const published = toRows(JSON.parse(read(`benchmarks/results/${file}`)));
    expect(published.some(({ warm }: { warm: number | null }) => warm !== null && warm > 0)).toBe(true);
  });

  it("links the homepage only to sections of the benchmark page that exist", () => {
    const links = [...read("website/index.html").matchAll(/benchmarks\/performance\.html#([\w-]+)/g)];
    const page = read("website/public/benchmarks/performance.html");
    expect(links.length).toBeGreaterThan(0);
    for (const [, id] of links) expect(page).toContain(`id="${id}"`);
  });
});
