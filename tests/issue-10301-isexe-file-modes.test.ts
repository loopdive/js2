// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { packagePerfEntry, resolvedDriverProgram } from "../scripts/lib/npm-compat-driver-program.mjs";
import { privateFileError, privateFileSetup } from "../src/node-library/private-files.js";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { buildNpmCompatPerfDriver, NPM_COMPAT_PERF_BENCHMARK_EXPORT } from "./dogfood/npm-compat-perf-specs.mjs";
import { packageEntryCompileOptions } from "./dogfood/package-entry-harness.mjs";
import { popularSpecs } from "./dogfood/popular/operations.mjs";
import { setupPopular } from "./dogfood/popular/setup.mjs";

it("keeps the existing isexe inputs and uses isolated Node storage", () => {
  expect(popularSpecs.isexe.samples).toEqual(["/bin/sh", "/js2-missing-executable", "/bin/ls"]);
  expect(packageEntryCompileOptions("isexe")).toMatchObject({ platform: "node", privateFs: true });
});

it("validates the actual mode at serialization", () => {
  let mode = 0o644;
  const files = {
    "/data": {
      text: "",
      get mode() {
        return mode;
      },
    },
  };
  expect(privateFileError(files)).toBeUndefined();
  mode = 0o40000;
  expect(() => privateFileSetup(files)).toThrow("Invalid privateFs file");
});

it.runIf(process.env.DOGFOOD_ISEXE === "1")(
  "mirrors only permissions for the executable fixtures",
  async () => {
    const setup = setupPopular("isexe");
    const api = await import(/* @vite-ignore */ pathToFileURL(setup.entryModulePath).href);
    const spec = popularSpecs.isexe;
    const expected = Object.fromEntries(
      ["/bin/sh", "/bin/ls"].map((path) => [path, { text: "", mode: statSync(path).mode & 0o777 }]),
    );
    expect(setup.privateFs).toEqual(expected);
    expect(packageEntryCompileOptions("isexe", setup.privateFs)).toMatchObject({ privateFs: expected });
    expect(spec.samples.map((input: string) => spec.nativeOperation(api, input))).toEqual([1, 0, 1]);
    expect(setupPopular("ms")).not.toHaveProperty("privateFs");

    const { driverRoot, specifier } = packagePerfEntry(setup, { importPath: setup.pin.entryModule });
    const lane = "standalone-dynamic";
    const driver = buildNpmCompatPerfDriver(spec, specifier, lane);
    const program = await resolvedDriverProgram(driverRoot, lane, driver, {
      platform: spec.platform,
      privateFs: setup.privateFs,
    });
    const built = await compilePreparedBenchmark(program, { target: "standalone" });
    if (!built.ok) throw new Error(built.error);
    const module = new WebAssembly.Module(built.binary);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const exports = new WebAssembly.Instance(module, {}).exports as Record<string, (...args: number[]) => number>;
    exports.__module_init?.();
    const run = exports[NPM_COMPAT_PERF_BENCHMARK_EXPORT]!;
    expect([0, 1, 2].map((seed) => run(1, seed))).toEqual(spec.expectedSamples);
    expect(run(6, 0)).toBe(4);
  },
  200_000,
);
