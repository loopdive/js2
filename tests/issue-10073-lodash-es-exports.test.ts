// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { packagePerfEntry, resolvedDriverProgram } from "../scripts/lib/npm-compat-driver-program.mjs";
import { setupNpmCompatCatalogPackage } from "./dogfood/npm-compat-catalog.mjs";
import {
  buildNpmCompatPerfDriver,
  getNpmCompatPerfSpec,
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
} from "./dogfood/npm-compat-perf-specs.mjs";

it("measures exactly the two methods exported by the pinned lodash-es barrel", async () => {
  const setup = setupNpmCompatCatalogPackage("lodash-es");
  const spec = getNpmCompatPerfSpec("lodash-es");
  const { url, specifier } = packagePerfEntry(setup, spec);
  expect(url).toBe(pathToFileURL(setup.entryModulePath).href);
  expect(specifier).toBe("./package/lodash.js");
  const pkg = await import(/* @vite-ignore */ url);
  for (const name of ["words", "kebabCase"]) {
    const entry = new URL(name + ".js", url).href;
    const mod = await import(/* @vite-ignore */ entry);
    expect(mod.default).toBe(pkg[name]);
  }
  for (const input of ["", "Bonjour Déjà vu", "a_1-B💡 12", "fooBar", spec.staticInput]) {
    expect(spec.nativeOperation(pkg, input)).toBe(pkg.words(input).length + pkg.kebabCase(input).length);
  }
  for (const lane of ["standalone-static", "standalone-dynamic"] as const) {
    const driver = buildNpmCompatPerfDriver(spec, specifier, lane);
    const program = await resolvedDriverProgram(setup.root, lane, driver);
    const files = Object.keys(program.files);
    for (const method of ["words", "kebabCase"]) expect(files.some((f) => f.endsWith("/" + method + ".js"))).toBe(true);
    expect(files.some((f) => f.endsWith("/template.js") || f.endsWith("/lodash.js"))).toBe(false);
    const body = driver.replaceAll('"./package/', '"' + new URL("./", url).href);
    const exports = await import(/* @vite-ignore */ "data:text/javascript," + encodeURIComponent(body));
    const dynamic = lane === "standalone-dynamic";
    for (const seed of [0, 1, 6, 4381]) {
      const expected = Array.from({ length: 77 }, (_, i) =>
        spec.nativeOperation(pkg, dynamic ? spec.dynamicInput(spec.staticInput, seed, i) : spec.staticInput),
      ).reduce((x, y) => x + y, 0);
      expect(exports[NPM_COMPAT_PERF_BENCHMARK_EXPORT](77, seed)).toBe(expected);
    }
  }
}, 30_000);
