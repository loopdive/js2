// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Script } from "node:vm";
import { expect, it } from "vitest";
import { programScript, SCRIPT_GLOBAL } from "../benchmarks/cold/script.mjs";
import { packagePerfEntry, resolvedDriverProgram } from "../scripts/lib/npm-compat-driver-program.mjs";
import { setupNpmCompatCatalogPackage } from "./dogfood/npm-compat-catalog.mjs";
import {
  buildNpmCompatPerfDriver,
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
  NPM_COMPAT_PERF_SPECS,
} from "./dogfood/npm-compat-perf-specs.mjs";

it("parses nested HTML with LinkeDOM's published worker in both npm drivers", async () => {
  const setup = setupNpmCompatCatalogPackage("linkedom");
  const pkg = JSON.parse(readFileSync(join(setup.root, "package/package.json"), "utf8"));
  const spec = NPM_COMPAT_PERF_SPECS.linkedom;
  const { driverRoot, url, specifier } = packagePerfEntry(setup, spec);
  expect(specifier).toBe(pkg.exports["./worker"].import.replace("./", "./package/"));
  const native = await import(/* @vite-ignore */ url);
  const { document } = native.parseHTML("<main><p id='a'>A &amp; B</p><p>C</p></main>");
  expect(document.querySelectorAll("p").length).toBe(2);
  expect(document.getElementById("a").textContent).toBe("A & B");
  for (const lane of ["standalone-static", "standalone-dynamic"] as const) {
    const driver = buildNpmCompatPerfDriver(spec, specifier, lane);
    const program = await resolvedDriverProgram(driverRoot, lane, driver);
    // Fresh Node processes expose atob, which the worker uses to load its entity tables.
    const globals: Record<string, any> = { atob };
    new Script(await programScript(program)).runInNewContext(globals);
    const run = globals[SCRIPT_GLOBAL][NPM_COMPAT_PERF_BENCHMARK_EXPORT];
    for (const seed of [0, 1, 4381]) {
      const dynamic = lane === "standalone-dynamic";
      const input = dynamic ? spec.dynamicInput(spec.staticInput, seed) : spec.staticInput;
      const expected = spec.nativeOperation(native, input);
      expect(expected).toBe(dynamic ? 48 + (seed % 7) : 55);
      expect(dynamic ? run(2, seed) : run(2)).toBe(2 * expected);
    }
  }
}, 30_000);
