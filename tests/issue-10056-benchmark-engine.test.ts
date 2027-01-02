// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10056) Benchmarks of all three targets: native programs that time themselves, and the filter of the website.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { measureCold } from "../benchmarks/cold/measure.mjs";
import { textDriver, textModule } from "../src/benchmarks/text-input.js";
import { buildNativeBenchmark, NATIVE_COMPILE, runNativeBenchmark } from "../src/benchmarks/native-program.js";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { groupsFor } from "../website/components/benchmark-programs.js";
import {
  comparable,
  engineIn,
  ENGINES,
  lanesFor,
  missingFrom,
  SERIES,
  withEngine,
} from "../website/components/benchmark-speed-data.js";
import { runtimeInputDriver } from "./dogfood/acorn-runtime-input.mjs";

const read = (path: string) => readFileSync(join(import.meta.dirname, "..", path), "utf8");

// Match the published microbenchmarks (4) and Acorn (3). An unoptimized module hid the type regression in #10227.
async function compiled(program: Parameters<typeof compilePreparedBenchmark>[0], optimizeLevel: 3 | 4) {
  const build = await compilePreparedBenchmark(program, { ...NATIVE_COMPILE, optimizeLevel });
  if (!build.ok) throw new Error(build.error);
  expect(build.optimized, build.optimizeWarning).toBe(true);
  return build.binary;
}

describe("native benchmark programs", () => {
  let folder: string;
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "js2-native-benchmark-"));
  });
  afterAll(() => rmSync(folder, { recursive: true }));

  it("passes the iteration count and a runtime seed to a native batch, including cold runs", async () => {
    const program = typedEntryProgram(
      "export function batch(count, seed) { let total = 0; for(let i = 0; i < count; i++) total += i + seed; return total; }",
      [{ name: "batch", arity: 2 }],
    );
    const native = join(folder, "seeded");
    buildNativeBenchmark(await compiled(program, 4), native, { entry: "batch", takesSeed: true });
    const run = runNativeBenchmark(native, { argument: 3, seed: 11, samples: 1 });
    expect(run).toMatchObject({ result: "36", sampleResult: "36" });
    expect(runNativeBenchmark(native, { argument: 3, seed: 0 }).result).toBe("3");
    const cold = await measureCold(program, [{ native }], { entry: "batch", args: [3, 5] }, 1);
    expect(cold.builds[0].us).toBeGreaterThan(0);
    expect(cold.js.us).toBeGreaterThan(0);
  });

  it("rejects transient changes even when the last measured result would match", async () => {
    const program = typedEntryProgram("let count = 0; export function run(n) { return ++count === 2 ? n + 1 : n; }", [
      { name: "run", arity: 1 },
    ]);
    const native = join(folder, "unstable");
    buildNativeBenchmark(await compiled(program, 3), native, { entry: "run", takesNumber: true, stableResult: true });
    for (const warmup of [0, 1]) {
      expect(() => runNativeBenchmark(native, { argument: 5, warmup, samples: 2 })).toThrow("result changed");
    }
  });

  it("time their export, warm and cold, and tell its result", async () => {
    const program = typedEntryProgram("export function run(n) { return n / 8; }", [{ name: "run", arity: 1 }]);
    const native = join(folder, "number");
    buildNativeBenchmark(await compiled(program, 4), native, { entry: "run", takesNumber: true });
    const run = runNativeBenchmark(native, { argument: 21, warmup: 2, samples: 3, sampleUs: 50 });
    expect(Number(run.result)).toBe(2.625);
    expect(run.samplesUs).toHaveLength(3);
    expect(run.batchSize).toBeGreaterThan(1);
    const { builds } = await measureCold(program, [{ native }], { entry: "run", args: [21] }, 1);
    expect(builds).toMatchObject([{ us: expect.any(Number), steps: { startup: 0 } }]);
  });

  it("hand over a text before every call, and check the results at the end", async () => {
    const source = `${runtimeInputDriver}
let calls = 0;
export function size(): number { calls++; return runtimeInputBuffer.source.length; }
export function check(): number { if (calls !== 3) throw new Error("not three calls"); return 0; }
`;
    const native = join(folder, "text");
    const textFile = join(folder, "text.utf16");
    writeFileSync(textFile, Buffer.from("größer 😀 ".repeat(20), "utf16le"));
    const program = { files: { "entry.ts": source }, entry: "entry.ts" };
    buildNativeBenchmark(await compiled(program, 3), native, { entry: "size", takesText: true, last: "check" });
    expect(runNativeBenchmark(native, { textFile, samples: 2 })).toMatchObject({ result: "200", batchSize: 1 });
    expect(() => runNativeBenchmark(native, { textFile, samples: 1 })).toThrow("the program stopped");
  });

  it("copies runtime text into a reserved string including NUL and unpaired surrogates", async () => {
    const entry = "entry.ts";
    const source = `${textDriver}
export function size(): number {
  const s = runtimeInputBuffer.source;
  return s.length === 0 ? 0 : s.length + s.charCodeAt(1) + s.charCodeAt(s.length - 1);
}`;
    const native = join(folder, "direct");
    const textFile = join(folder, "input.utf16");
    const binary = await compiled({ files: { ...textModule, [entry]: source }, entry }, 3);
    buildNativeBenchmark(binary, native, { entry: "size", takesText: "utf16" });
    for (const input of ["", "a\0😀\ud800", "A".repeat(150000) + "π"]) {
      writeFileSync(textFile, input, "utf16le");
      const expected = String(
        input.length ? input.length + input.charCodeAt(1) + input.charCodeAt(input.length - 1) : 0,
      );
      expect(runNativeBenchmark(native, { textFile, samples: 2 })).toMatchObject({
        result: expected,
        sampleResult: expected,
      });
    }
    writeFileSync(textFile, Buffer.of(1));
    expect(() => runNativeBenchmark(native, { textFile })).toThrow(/invalid UTF-16/);
  });
});

describe("the choice on the website (#10425)", () => {
  const lane = (build: string, warm: number | null = 1) => ({ build, warm, cold: 1 });
  const all = ["WasmGC", "Linear memory, Node.js", "Linear memory, Wasmtime", "Native"].map((build) => lane(build));
  const builds = (lanes: { build: string }[]) => lanes.map(({ build }) => build);
  const choice = (target: string, engine = "all") => ({ target, engine });

  it("shows every target, or the chosen one (#11021)", () => {
    expect(builds(lanesFor(choice("all"), all))).toEqual(builds(all));
    expect(builds(lanesFor(choice("all", "v8"), all))).toEqual(["WasmGC", "Linear memory, Node.js", "Native"]);
    expect(builds(lanesFor(choice("all", "wasmtime"), all))).toEqual(["Linear memory, Wasmtime", "Native"]);
    expect(builds(lanesFor(choice("linear"), all))).toEqual(["Linear memory, Node.js", "Linear memory, Wasmtime"]);
    expect(builds(lanesFor(choice("linear", "wasmtime"), all))).toEqual(["Linear memory, Wasmtime"]);
    expect(builds(lanesFor(choice("wasmgc", "wasmtime"), all))).toEqual([]);
    expect(builds(lanesFor(choice("native", "wasmtime"), all))).toEqual(["Native"]);
  });

  it("names what was not measured for a choice", () => {
    expect(missingFrom(choice("all"), all)).toBeNull();
    expect(missingFrom(choice("all", "wasmtime"), all)).toBe("Not measured for WasmGC in Wasmtime.");
    expect(missingFrom(choice("linear"), [lane("WasmGC")])).toBe("Not measured for Linear memory.");
    expect(missingFrom(choice("native", "wasmtime"), [lane("WasmGC")])).toBe("Not measured for Native.");
    expect(missingFrom(choice("linear"), [lane("QuickJS")])).toBeNull();
  });

  it("shows both engines, and the address keeps another engine", () => {
    const page = "https://example.org/performance.html";
    expect(engineIn(page)).toBe("all");
    for (const engine of Object.keys(ENGINES)) expect(engineIn(withEngine(page, engine))).toBe(engine);
    expect(withEngine(`${page}?engine=wasmtime#octane`, "all")).toBe(`${page}#octane`);
  });

  it("keeps other runtimes beside the chosen build, but not alone", () => {
    const runtimes = [lane("WasmGC"), lane("Interpreter")];
    expect(lanesFor(choice("wasmgc"), runtimes)).toEqual(runtimes);
    expect(lanesFor(choice("linear"), runtimes)).toEqual([]);
    expect(lanesFor(choice("linear"), [lane("QuickJS")])).toHaveLength(1);
    const groups = [{ title: "Strings", programs: [{ name: "a", lanes: runtimes }] }];
    expect(groupsFor(choice("linear"), groups)).toEqual([]);
  });

  it("keeps the serverless benchmark in Wasmtime", () => {
    const row = { name: "fib", wasmUs: 4, linearUs: 2, jsUs: 4 };
    const rows = SERIES.wasmtime.rows(["cold", "warm"].map((scenario) => ({ ...row, scenario })));
    for (const engine of Object.keys(ENGINES)) {
      expect(builds(lanesFor(choice("linear", engine), rows))).toEqual(["Linear memory"]);
    }
  });

  it("takes the medians of all targets over the same programs", () => {
    const everywhere = [lane("WasmGC"), lane("Native")];
    expect(comparable([everywhere, [lane("WasmGC"), lane("Native", null)], [lane("WasmGC")]])).toEqual(everywhere);
  });

  it("shows genuine native npm measurements as Native", () => {
    const row = { inputMode: "runtime-dynamic", jsUs: 4, wasmUs: 2, coldJsUs: 6, coldWasmUs: 2 };
    const rows = SERIES.npm.rows([
      { ...row, name: "ms · native", harnessPlacement: "native" },
      { ...row, name: "ms · standalone", harnessPlacement: "standalone" },
      { ...row, name: "ms · linear", harnessPlacement: "linear" },
      { ...row, name: "static", inputMode: "compile-time-static", harnessPlacement: "native" },
    ]);
    const lanes = lanesFor(choice("all"), rows);
    expect(lanes[0]).toMatchObject({ program: "ms", build: "Native", warm: 2, cold: 3 });
    expect(builds(lanes)).toEqual(["Native", "WasmGC", "Linear memory"]);
  });

  it("reads the native lane of the micro benchmarks and of Octane", () => {
    const rows = ["js", "gc-native", "linear-memory", "native"].map((strategy, index) => ({
      name: "array/sum",
      strategy,
      medianMs: 4 / 2 ** index,
      coldMs: 1,
    }));
    const small = SERIES.small.rows(rows).map(({ build, warm }: { build: string; warm: number }) => [build, warm]);
    expect(small).toEqual([["WasmGC", 2], ["Linear memory", 4], ["Native", 8]]); // prettier-ignore
    const octane = {
      programs: [{ name: "Richards", target: "native", wasmUs: 1, jsUs: 2, coldWasmUs: 1, coldJsUs: 1 }],
    };
    expect(SERIES.octane.rows(octane)).toMatchObject([{ build: "Native", warm: 2 }]);
  });

  it("reads both compiled lanes of the Wasmtime benchmark (#10171)", () => {
    const rows = ["cold", "warm"].map((scenario) => ({ name: "fib", scenario, wasmUs: 4, linearUs: 2, jsUs: 4 }));
    expect(SERIES.wasmtime.rows(rows)).toMatchObject([
      { program: "fib", build: "WasmGC", warm: 1, cold: 1 },
      { program: "fib", build: "Linear memory", warm: 2, cold: 2 },
    ]);
  });

  it("is above the benchmarks of both pages", () => {
    for (const page of ["website/index.html", "website/public/benchmarks/performance.html"]) {
      const html = read(page);
      expect(html.match(/<benchmark-engine/g)).toHaveLength(1);
      expect(html.indexOf("<benchmark-engine")).toBeLessThan(html.search(/<benchmark-(speeds|table)/));
    }
  });
});
