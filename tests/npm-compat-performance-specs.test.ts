// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import { packagePerfEntry, resolvedDriverProgram } from "../scripts/lib/npm-compat-driver-program.mjs";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.ts";
import { setupEslint } from "./dogfood/setup-eslint.mjs";
import { observeFunctionTexts } from "./helpers/observe-function-texts.mjs";
import { NPM_COMPAT_CATALOG_NAMES, setupNpmCompatCatalogPackage } from "./dogfood/npm-compat-catalog.mjs";
import {
  buildNpmCompatPerfDriver,
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
  NPM_COMPAT_PERF_PACKAGE_NAMES,
  NPM_COMPAT_PERF_SPECS,
} from "./dogfood/npm-compat-perf-specs.mjs";

import { packageNamespace } from "./dogfood/workloads/workload.mjs";
import { popularNames, declarationsOnly } from "./dogfood/popular/setup.mjs";

const LEGACY_PACKAGES = ["acorn", "marked", "clsx", "cookie", "eslint", "prettier", "react"];

describe("npm compatibility performance coverage", () => {
  it("has one workload spec for every curated package", () => {
    const expected = new Set([
      ...LEGACY_PACKAGES,
      ...NPM_COMPAT_CATALOG_NAMES,
      ...popularNames.filter((name: string) => !declarationsOnly(name)),
    ]);
    expect(new Set(NPM_COMPAT_PERF_PACKAGE_NAMES)).toEqual(expected);
  });

  it("gives every package a static and a runtime-dynamic standalone driver, state inside the export", () => {
    for (const [name, spec] of Object.entries(NPM_COMPAT_PERF_SPECS)) {
      expect(spec.staticInput, name).toEqual(expect.any(String));
      expect(spec.dynamicInput, name).toEqual(expect.any(Function));
      expect(spec.dynamicSource, name).toEqual(expect.any(String));
      expect(spec.nativeOperation, name).toEqual(expect.any(Function));
      for (const [lane, params] of [
        ["standalone-static", "iterations"],
        ["standalone-dynamic", "iterations, seed"],
      ]) {
        const driver = buildNpmCompatPerfDriver(spec, "./package/index.js", lane);
        expect(driver, `${name} ${lane}`).toContain(`export function ${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(${params})`);
        // (#8054) The Prepared path refuses top-level driver state: only imports, the files of the guest and the export
        // are top level.
        const setup = driver.slice(0, driver.indexOf("\nexport function ")).split("\n").filter(Boolean);
        for (const line of setup) expect(line, `${name} ${lane}`).toMatch(/^(import|mkdirSync|writeFileSync)\b/);
        expect(setup.filter((line) => /^import (?!.*"node:)/.test(line))).toHaveLength(1 + (spec.parts?.length ?? 0));
      }
    }
  });

  it("uses the verified installed entry when setup relocates the package", () => {
    const setup = {
      root: "/path with spaces",
      entryModulePath: "/path with spaces/lib/api.js",
      pin: { entryModule: "package/lib/api.js" },
    };
    expect(packagePerfEntry(setup, { importPath: setup.pin.entryModule })).toEqual({
      driverRoot: setup.root,
      url: "file:///path%20with%20spaces/lib/api.js",
      specifier: "./lib/api.js",
    });
  });

  it("observes only Function argument texts and restores the original even after a failed run", () => {
    const original = globalThis.Function;
    const samples = observeFunctionTexts(() => {
      new Function("x", "return x + 1")(7);
      Function("return 3")();
    });
    expect(globalThis.Function).toBe(original);
    expect(samples).toEqual([["x", "return x + 1"], ["return 3"]]);
    expect(() => observeFunctionTexts(() => new Function("return ("))).toThrow(SyntaxError);
    expect(globalThis.Function).toBe(original);
  });

  it("runs the same pinned Linter through ESLint's public universal entry in both drivers", async () => {
    const setup = setupEslint();
    const spec = NPM_COMPAT_PERF_SPECS.eslint;
    const { driverRoot, url, specifier } = packagePerfEntry(setup, spec);
    expect(setup.entryModulePath).toBe(join(setup.root, "lib/api.js"));
    expect(realpathSync(fileURLToPath(url))).toBe(realpathSync(join(setup.root, "lib/universal.js")));
    expect(specifier).toBe("eslint/universal");
    const pkg = await import(/* @vite-ignore */ url);
    const api = await import(/* @vite-ignore */ pathToFileURL(setup.entryModulePath).href);
    expect(pkg.Linter).toBe(api.Linter);
    for (const lane of ["standalone-static", "standalone-dynamic"] as const) {
      const driver = buildNpmCompatPerfDriver(spec, specifier, lane);
      const program = await resolvedDriverProgram(driverRoot, lane, driver, spec);
      // One validator of the options for each rule.
      expect(program.observedFunctionTexts.length).toBeGreaterThan(0);
      for (const texts of program.observedFunctionTexts) expect(texts.at(-1)).toContain("validate.schema");
      const files = Object.keys(program.files);
      expect(files.some((file) => file.endsWith("node_modules/eslint/lib/universal.js"))).toBe(true);
      expect(files.some((file) => file.endsWith("eslint/lib/config/config-loader.js"))).toBe(false);
    }
    expect(spec.nativeOperation(pkg, spec.staticInput)).toBeGreaterThan(0);
    expect(spec.nativeOperation(pkg, "")).toBe(0);
    expect(() => spec.nativeOperation({}, spec.staticInput)).toThrow(TypeError);
  }, 120_000);

  it("runs Lit's templates and directives in the native and Prepared drivers", async () => {
    const setup = setupNpmCompatCatalogPackage("lit");
    const spec = NPM_COMPAT_PERF_SPECS.lit;
    const { url, specifier } = packagePerfEntry(setup, spec);
    const pkg = await packageNamespace({ driverRoot: setup.root, url }, spec.parts);
    for (const lane of ["standalone-static", "standalone-dynamic"] as const) {
      const driver = buildNpmCompatPerfDriver(spec, specifier, lane);
      const program = await resolvedDriverProgram(setup.root, lane, driver);
      const build = await compilePreparedBenchmark(program, { target: "standalone" });
      if (!build.ok) throw new Error(build.error);
      const { instance } = await WebAssembly.instantiate(build.binary, {});
      const exports = instance.exports as Record<string, (...args: number[]) => number>;
      exports.__module_init?.();
      const run = exports[NPM_COMPAT_PERF_BENCHMARK_EXPORT];
      const dynamic = lane === "standalone-dynamic";
      for (const seed of [0, 1]) {
        const input = (index: number) =>
          dynamic ? spec.dynamicInput(spec.staticInput, seed, index) : spec.staticInput;
        const values = [0, 1, 2].map((index) => spec.nativeOperation(pkg, input(index)));
        expect(run(1, seed)).toBe(values[0]);
        expect(run(3, seed)).toBe(values[0] + values[1] + values[2]);
      }
    }
  }, 120_000);
});
