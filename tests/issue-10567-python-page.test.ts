// #10567 — the website's page /python/: its programs do what Python does, and its result files say what the page shows.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { compileMulti } from "../src/index.js";
// @ts-expect-error a script of the website
import { SERIES } from "../website/components/benchmark-speed-data.js";

const ROOT = resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(resolve(ROOT, file), "utf8");
const results = (file: string) => JSON.parse(read(`website/public/benchmarks/results/${file}`));

/** What CPython 3.14.6 answers for a small input. */
const ANSWERS: readonly [program: string, size: number, answer: number][] = [
  ["fibonacci", 12, 144],
  ["mandelbrot", 16, 46],
  ["nbody", 10, -0.16928787848305654],
  ["queens", 5, 10],
  ["sieve", 1000, 168],
  ["sorting", 300, 2200],
  ["spectral_norm", 10, 1.2718440192507245],
  ["trees", 5, 63],
  ["words", 2, 344],
];

describe("#10567 the page on the Python compiler", () => {
  it.each(ANSWERS)("%s gives Python's answer on both memories", async (program, size, answer) => {
    const files = {
      "main.ts": `import { run as python } from "./${program}.py";
export function run(size: number): number { return python(size); }`,
      [`${program}.py`]: read(`scripts/python-benchmarks/programs/${program}.py`),
    };
    for (const target of ["standalone", "linear"] as const) {
      const { errors, binary } = await compileMulti(files, "main.ts", { target });
      expect(errors).toEqual([]);
      const { instance } = await WebAssembly.instantiate(binary);
      expect((instance.exports.run as (size: number) => number)(size)).toBe(answer);
    }
  });

  it("shows each program for WasmGC, linear memory and native, relative to CPython", () => {
    const content = results("python.json");
    const rows = SERIES.python.rows(content);
    expect(content.programs.map(({ id }: { id: string }) => id).sort()).toEqual(ANSWERS.map(([program]) => program));
    expect(rows.slice(0, 3).map(({ build }: { build: string }) => build)).toEqual([
      "WasmGC",
      "Linear memory",
      "Native",
    ]);
    const [{ times }] = content.programs;
    expect(rows[0].warm).toBe(times.cpython.warm / times.standalone.warm);
  });

  it("counts every module of CPython's test suite", () => {
    const { modules, cases } = results("cpython-tests.json");
    expect(modules).toHaveLength(492);
    for (const count of ["total", "passed"]) {
      const total = modules.reduce((sum: number, module: Record<string, number>) => sum + module[count]!, 0);
      expect(total).toBe(cases[count]);
    }
  });

  it("ends the history of the pass rate with the results that the page shows", () => {
    const history: { commit: string; timestamp: string; passed: number; total: number }[] =
      results("cpython-history.json");
    const { commit, cases } = results("cpython-tests.json");
    expect(history.length).toBeGreaterThan(1);
    expect(history.at(-1)).toMatchObject({ commit, passed: cases.passed, total: cases.total });
    const times = history.map(({ timestamp }) => Date.parse(timestamp));
    expect(times).toEqual(times.toSorted((a, b) => a - b));
  });

  it("is linked from the homepage, and its links to the site exist", () => {
    expect(read("website/index.html")).toContain('href="./python/"');
    const page = read("website/python/index.html");
    const folders = [...page.matchAll(/href="\.\.\/([\w/-]+\/)["?]/g)].map(([, folder]) => folder);
    expect(folders.length).toBeGreaterThan(3);
    for (const folder of folders) expect(existsSync(resolve(ROOT, "website", folder!, "index.html"))).toBe(true);
    for (const [, id] of page.matchAll(/"href":"#([\w-]+)"/g)) expect(page).toContain(`id="${id}"`);
  });
});
