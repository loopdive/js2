// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9435) Cold times of the benchmarks, and the rows the website builds from the published files.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { measureCold } from "../benchmarks/cold/measure.mjs";
import { publishedOctane } from "../benchmarks/octane/publish.mjs";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { allRows, medians, nearV8, SERIES } from "../website/components/benchmark-speed-data.js";

const read = (path: string) => readFileSync(join(import.meta.dirname, "..", path), "utf8");

describe("cold runs", () => {
  const program = typedEntryProgram("export function run(n) { return n * 2; }", [{ name: "run", arity: 1 }]);
  const wrongProgram = typedEntryProgram("export function run(n) { return n * 3; }", [{ name: "run", arity: 1 }]);

  it("times the script and the module, and rejects a wrong result", async () => {
    const build = await compilePreparedBenchmark(program, { target: "standalone" });
    if (!build.ok) throw new Error(build.error);
    const { jsUs, wasmUs } = await measureCold(program, [build.binary], { entry: "run", args: [21] }, 1);
    expect(jsUs).toBeGreaterThan(0);
    expect(wasmUs).toEqual([expect.any(Number)]);
    await expect(measureCold(wrongProgram, [build.binary], { entry: "run", args: [21] }, 1)).rejects.toThrow(
      "cold runs disagree: wasm returned 42, not 63",
    );
  });
});

describe("published Octane series", () => {
  it("refuses a run that left programs out", () => {
    expect(() => publishedOctane({ rows: [] })).toThrow("left programs out");
  });
});

describe("rows of the website", () => {
  const rows = [
    { program: "a", build: "WasmGC", warm: 0.4, cold: 0.2 },
    { program: "a", build: "Linear memory", warm: 0.5, cold: null },
    { program: "b", build: "WasmGC", warm: 0.1, cold: 0.1 },
    { program: "c", build: "WasmGC", warm: null, cold: null, problem: "Not measured yet" },
    { program: "d", build: "WasmGC", warm: 2, cold: 0.6 },
  ];

  it("lists each program near V8 once, with its fastest build", () => {
    expect(nearV8(rows).map(({ program, build }) => [program, build])).toEqual([
      ["d", "WasmGC"],
      ["a", "Linear memory"],
    ]);
  });

  it("takes medians per build over the programs that ran", () => {
    expect(medians(rows)).toEqual([
      { program: "Median of 3 programs", build: "WasmGC", warm: 0.4, cold: 0.2 },
      { program: "Median of 1 programs", build: "Linear memory", warm: 0.5, cold: null },
    ]);
  });

  it("keeps the builds of a program together and puts a program that does not run last", () => {
    expect(allRows(rows).map(({ program }) => program)).toEqual(["d", "a", "a", "b", "c"]);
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
