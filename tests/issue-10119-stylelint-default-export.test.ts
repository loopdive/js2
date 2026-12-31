// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { packagePerfEntry } from "../scripts/lib/npm-compat-driver-program.mjs";
import { setupNpmCompatCatalogPackage } from "./dogfood/npm-compat-catalog.mjs";
import {
  buildNpmCompatPerfDriver,
  getNpmCompatPerfSpec,
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
} from "./dogfood/npm-compat-perf-specs.mjs";

it.each([
  ["standalone-static", 18],
  ["standalone-dynamic", 47],
] as const)("reads lint from the published Stylelint export in %s", async (lane, first) => {
  const spec = getNpmCompatPerfSpec("stylelint");
  const setup = setupNpmCompatCatalogPackage("stylelint");
  expect(spec.importPath).toBe(setup.pin.entryModule);
  const { url } = packagePerfEntry(setup, spec);
  const namespace = await import(url);
  expect(typeof namespace.default.lint).toBe("function");

  // Give the generated driver an absolute import so it can run as an in-memory ES module.
  const source = buildNpmCompatPerfDriver(spec, url, lane);
  const driver = await import(`data:text/javascript,${encodeURIComponent(source)}`);
  const run = driver[NPM_COMPAT_PERF_BENCHMARK_EXPORT];
  const seed = 4381;
  const dynamic = lane === "standalone-dynamic";
  let expected = 0;
  for (let index = 0; index < 11; index++) {
    const input = dynamic ? spec.dynamicInput(spec.staticInput, seed, index) : spec.staticInput;
    expected += spec.nativeOperation(namespace, input);
    if (index === 0) expect(expected).toBe(first);
    const count = index + 1;
    expect(dynamic ? run(count, seed) : run(count)).toBe(expected);
  }
});
