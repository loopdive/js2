// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { packagePerfEntry, resolvedDriverProgram } from "../scripts/lib/npm-compat-driver-program.mjs";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.ts";
import { setupNpmCompatCatalogPackage } from "./dogfood/npm-compat-catalog.mjs";
import {
  buildNpmCompatPerfDriver,
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
  NPM_COMPAT_PERF_SPECS,
} from "./dogfood/npm-compat-perf-specs.mjs";

const spec = NPM_COMPAT_PERF_SPECS.axios;

async function fixture() {
  const setup = setupNpmCompatCatalogPackage("axios");
  const { url, specifier } = packagePerfEntry(setup, spec);
  const api = await import(/* @vite-ignore */ pathToFileURL(setup.entryModulePath).href);
  const helper = await import(/* @vite-ignore */ url);
  return { setup, url, specifier, api, helper };
}

it("uses the same function as the root Axios export and preserves the catalog entry", async () => {
  const { setup, url, specifier, api, helper } = await fixture();
  expect(setup.pin.entryModule).toBe("package/index.js");
  expect(specifier).toBe("./package/lib/helpers/isAxiosError.js");
  const manifest = JSON.parse(readFileSync(new URL("../../package.json", url), "utf8"));
  expect(manifest.exports["./unsafe/*"]).toBe("./lib/*");
  expect(helper.default).toBe(api.isAxiosError);
  expect(helper.default).toBe(api.default.isAxiosError);
  expect(helper.default(new api.AxiosError("probe"))).toBe(true);
  expect(spec.staticInput).toBe("https://example.com/npm");
  expect(spec.operation).toBe("isAxiosError({ config: { url: input } }) ? 1 : 0");
});

// Both measured inputs lack the marker. Only the separate control varies it at run time.
it.each(["standalone-static", "standalone-dynamic", "alternating marker"] as const)(
  "checks Axios isAxiosError against the root Node export for %s",
  async (mode) => {
    const { setup, specifier, api, helper } = await fixture();
    const control = mode === "alternating marker";
    const lane = control ? "standalone-dynamic" : mode;
    const workload = control
      ? {
          ...spec,
          operation: "isAxiosError({ config: { url: input }, isAxiosError: ((seed + index) & 1) === 0 }) ? 1 : 0",
        }
      : spec;
    const driver = buildNpmCompatPerfDriver(workload, specifier, lane);
    const program = await resolvedDriverProgram(setup.root, lane, driver);
    const build = await compilePreparedBenchmark(program, { target: "standalone" });
    if (!build.ok) throw new Error(build.error);
    const module = await WebAssembly.compile(build.binary);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const { exports } = await WebAssembly.instantiate(module, {});
    const run = exports[NPM_COMPAT_PERF_BENCHMARK_EXPORT] as (n: number, seed?: number) => number;
    if (typeof exports.__module_init === "function") exports.__module_init();
    for (const seed of [0, 1, 4381]) {
      const expected = [0, 1, 2].map((index) => {
        const url = lane === "standalone-static" ? spec.staticInput : spec.dynamicInput(spec.staticInput, seed, index);
        expect(url).toBe(lane === "standalone-static" ? spec.staticInput : spec.staticInput + "/" + (seed % 7));
        const config = { url };
        if (control) return Number(api.isAxiosError({ config, isAxiosError: (seed + index) % 2 === 0 }));
        const oracle = Number(api.isAxiosError({ config }));
        expect(spec.nativeOperation(helper, url)).toBe(oracle);
        return oracle;
      });
      expect(expected).toEqual(control ? (seed % 2 ? [0, 1, 0] : [1, 0, 1]) : [0, 0, 0]);
      const batch = (n: number) => (lane === "standalone-static" ? run(n) : run(n, seed));
      expect(batch(1)).toBe(expected[0]);
      expect(batch(3)).toBe(expected[0] + expected[1] + expected[2]);
    }
  },
  180_000,
);
