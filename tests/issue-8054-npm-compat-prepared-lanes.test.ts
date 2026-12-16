// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8054 slice 3 — the npm-compat perf lanes compile on the Prepared whole-program path. The generic driver keeps
// its state inside the exported function, calls the imported bindings directly and accumulates `Number(...)`, so a
// package the Prepared path can compile measures; one it cannot is a failed lane with the refusal (#3904).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.ts";
import {
  buildNpmCompatPerfDriver,
  getNpmCompatPerfSpec,
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
  NPM_COMPAT_PERF_LANE_ARITY,
} from "./dogfood/npm-compat-perf-specs.mjs";

const CLSX_LIKE = `export function clsx(first, second) { return first + " " + second; }\n`;
const nativeClsx = { clsx: (first: string, second: string) => `${first} ${second}` };

async function runLane(lane: "standalone-static" | "standalone-dynamic", iterations: number, seed: number) {
  const driver = buildNpmCompatPerfDriver(getNpmCompatPerfSpec("clsx"), "./clsx.mjs", lane);
  const typed = typedEntryProgram(driver, [
    { name: NPM_COMPAT_PERF_BENCHMARK_EXPORT, arity: NPM_COMPAT_PERF_LANE_ARITY[lane] },
  ]);
  const build = await compilePreparedBenchmark(
    { files: { "clsx.mjs": CLSX_LIKE, ...typed.files }, entry: typed.entry },
    { target: "standalone" },
  );
  if (!build.ok) throw new Error(`${build.stage}: ${build.error}`);
  const { instance } = await WebAssembly.instantiate(build.binary, {});
  const exports = instance.exports as Record<string, (...args: number[]) => number>;
  exports.__module_init?.();
  return exports[NPM_COMPAT_PERF_BENCHMARK_EXPORT](iterations, seed);
}

describe("#8054 npm-compat perf lanes on the Prepared path", () => {
  it("a generic static driver compiles host-free and matches the native checksum", async () => {
    const spec = getNpmCompatPerfSpec("clsx");
    expect(await runLane("standalone-static", 3, 0)).toBe(3 * spec.nativeOperation(nativeClsx, spec.staticInput));
  });

  it("a generic dynamic driver takes its seed after compilation", async () => {
    const spec = getNpmCompatPerfSpec("clsx");
    let expected = 0;
    for (let index = 0; index < 3; index++) {
      expected += spec.nativeOperation(nativeClsx, spec.dynamicInput(spec.staticInput, 4381, index));
    }
    expect(await runLane("standalone-dynamic", 3, 4381)).toBe(expected);
  });

  it("the generator compiles only through the Prepared helper and never falls back", () => {
    const source = readFileSync(join(__dirname, "..", "scripts", "generate-npm-compat-report.mjs"), "utf-8");
    expect(source).not.toMatch(/\bcompileProject\(|\bcompileMulti\(|await compile\(/);
    expect(source).not.toMatch(/"js-host"/);
    const failed = source.slice(source.indexOf("function failedLane("));
    expect(failed.slice(0, failed.indexOf("\n}\n"))).toContain("compilerPath: PREPARED_COMPILER_PATH");
    const measured = source.slice(source.indexOf("async function measurePreparedLane("));
    expect(measured.slice(0, measured.indexOf("\n}\n"))).toContain("compilerPath: PREPARED_COMPILER_PATH");
  });
});
