// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";

import { packagePerfEntry, resolvedDriverProgram } from "../scripts/lib/npm-compat-driver-program.mjs";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.ts";
import { NPM_COMPAT_CATALOG_NAMES, setupNpmCompatCatalogPackage } from "./dogfood/npm-compat-catalog.mjs";
import {
  buildNpmCompatPerfDriver,
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
  NPM_COMPAT_PERF_PACKAGE_NAMES,
  NPM_COMPAT_PERF_SPECS,
} from "./dogfood/npm-compat-perf-specs.mjs";

const LEGACY_PACKAGES = ["acorn", "marked", "clsx", "cookie", "eslint", "prettier", "react"];

describe("npm compatibility performance coverage", () => {
  it("has one workload spec for every curated package", () => {
    const expected = new Set([...LEGACY_PACKAGES, ...NPM_COMPAT_CATALOG_NAMES]);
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
        // (#8054) The Prepared path refuses top-level driver state: only imports and the export are top level.
        const topLevel = driver.split("\n").filter((line) => /^\S/.test(line) && line !== "}");
        expect(topLevel, `${name} ${lane}`).toEqual([
          ...Array.from({ length: name === "lodash-es" ? 2 : 1 }, () => expect.stringMatching(/^import /)),
          expect.stringMatching(/^export function /),
        ]);
      }
    }
  });

  it("uses the verified installed entry when setup relocates the package", () => {
    const setup = {
      root: "/path with spaces",
      entryModulePath: "/path with spaces/lib/api.js",
      pin: { entryModule: "package/lib/api.js" },
    };
    expect(packagePerfEntry(setup, NPM_COMPAT_PERF_SPECS.eslint)).toEqual({
      url: "file:///path%20with%20spaces/lib/api.js",
      specifier: "./lib/api.js",
    });
  });

  it("runs Lit's public when directive with both callbacks in the native and Prepared drivers", async () => {
    const setup = setupNpmCompatCatalogPackage("lit");
    const spec = NPM_COMPAT_PERF_SPECS.lit;
    const { url, specifier } = packagePerfEntry(setup, spec);
    expect(specifier).toBe("./package/directives/when.js");
    const pkg = await import(/* @vite-ignore */ url);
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
        expect(values).toEqual(!dynamic ? [3, 3, 3] : seed ? [3, 2, 3] : [2, 3, 2]);
        expect(run(1, seed)).toBe(values[0]);
        expect(run(3, seed)).toBe(values[0] + values[1] + values[2]);
      }
    }
  }, 60000);
});
