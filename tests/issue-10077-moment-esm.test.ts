// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";

import { packagePerfEntry } from "../scripts/lib/npm-compat-driver-program.mjs";
import { setupNpmCompatCatalogPackage } from "./dogfood/npm-compat-catalog.mjs";
import { buildNpmCompatPerfDriver, getNpmCompatPerfSpec } from "./dogfood/npm-compat-perf-specs.mjs";

it("#10077 measures the published Moment ES module and keeps the CommonJS package entry", async () => {
  const setup = setupNpmCompatCatalogPackage("moment");
  const manifest = JSON.parse(readFileSync(join(setup.root, "package/package.json"), "utf8"));
  expect(manifest).toMatchObject({
    name: "moment",
    version: "2.30.1",
    main: "./moment.js",
    "jsnext:main": "./dist/moment.js",
  });
  expect(setup.pin.entryModule).toBe("package/moment.js");

  const spec = getNpmCompatPerfSpec("moment");
  const { url, specifier } = packagePerfEntry(setup, spec);
  expect(spec.sampleOp).toContain("ESM");
  expect(url).toBe(pathToFileURL(join(setup.root, "package", manifest["jsnext:main"])).href);
  expect(specifier).toBe("./package/dist/moment.js");
  for (const lane of ["standalone-static", "standalone-dynamic"]) {
    const driver = buildNpmCompatPerfDriver(spec, specifier, lane);
    expect(driver).toContain('import __pkg from "./package/dist/moment.js"');
    expect(driver).toContain('__pkg(input).format("YYYY-MM-DD").length');
    expect(driver).toContain(
      lane === "standalone-static"
        ? "const input = __npmCompatStaticInput"
        : '(seed % 2) ? "2021-02-03" : "2020-01-02"',
    );
  }

  // Both outputs have length ten. A checksum alone cannot detect a swapped date.
  const main = createRequire(import.meta.url)(setup.entryModulePath);
  const esm = await import(/* @vite-ignore */ url);
  const inputs = [spec.staticInput, spec.dynamicInput(spec.staticInput, 0), spec.dynamicInput(spec.staticInput, 4381)];
  expect(inputs).toEqual(["2020-01-02", "2020-01-02", "2021-02-03"]);
  for (const input of inputs) {
    const expected = main(input).format("YYYY-MM-DD");
    expect(expected).toBe(input);
    expect(esm.default(input).format("YYYY-MM-DD")).toBe(expected);
    expect(spec.nativeOperation(esm, input)).toBe(expected.length);
  }
});
