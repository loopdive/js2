// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8054) The programs the npm-compat perf lanes hand to the Prepared path: a driver beside its package, behind the
// typed TS entry.
import { rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

import { typedEntryProgram } from "../../src/benchmarks/prepared-compile.ts";
import { runtimeInputDriver } from "../../tests/dogfood/acorn-runtime-input.mjs";
import {
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
  NPM_COMPAT_PERF_LANE_ARITY,
} from "../../tests/dogfood/npm-compat-perf-specs.mjs";
import { resolvedProgram } from "./resolved-program.mjs";

/** A bespoke driver next to its package file, behind the typed TS entry the Prepared path calls. */
export function packageDriverProgram(packageFileName, packageSource, driver, exports) {
  const typed = typedEntryProgram(driver, exports);
  return { ...typed, files: { [packageFileName]: packageSource, ...typed.files } };
}

/** Compile Acorn as the parser. Its input is loaded only after instantiation. */
export function acornDriverProgram(parserSource) {
  const driver = `import { parse } from "./acorn.mjs";
${runtimeInputDriver}
export function ${NPM_COMPAT_PERF_BENCHMARK_EXPORT}(iterations: number): number {
  var options = { ecmaVersion: 2022, sourceType: "module" };
  var checksum = 0;
  for (var index = 0; index < iterations; index++) {
    checksum += Number(parse(runtimeInputBuffer.source, options).body.length);
  }
  return checksum;
}`;
  return { files: { "acorn.mjs": parserSource, "driver.ts": driver }, entry: "driver.ts" };
}

/** Both runtimes must load the same public submodule. Keep the verified
 * installed entry for packages such as ESLint whose setup relocates it. */
export function packagePerfEntry({ root, entryModulePath, pin }, spec) {
  const entry = spec.importPath === pin.entryModule ? entryModulePath : join(root, spec.importPath);
  return { url: pathToFileURL(entry).href, specifier: "./" + relative(root, entry).replaceAll("\\", "/") };
}

/** The package graph a generated driver imports. */
export async function resolvedDriverProgram(root, lane, driver) {
  // The process id keeps two concurrent runs on one package install from overwriting each other's driver.
  const driverPath = join(root, `.js2-npm-compat-perf-${lane}-${process.pid}.mjs`);
  writeFileSync(driverPath, driver);
  try {
    const exports = [{ name: NPM_COMPAT_PERF_BENCHMARK_EXPORT, arity: NPM_COMPAT_PERF_LANE_ARITY[lane] }];
    return await resolvedProgram(root, driverPath, exports);
  } finally {
    rmSync(driverPath, { force: true });
  }
}
