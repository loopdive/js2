// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8054) The programs the npm-compat perf lanes hand to the Prepared path: a driver beside its package, behind the
// typed TS entry.
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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
export function packagePerfEntry({ root, entryModulePath, pin, driverRoot = root }, spec) {
  // An installed package can expose a smaller public entry with the same API.
  // Resolve its self-reference from the verified installation for the oracle.
  if (spec.importPath.startsWith(`${pin.name}/`)) {
    const entry = createRequire(entryModulePath).resolve(spec.importPath);
    return { driverRoot, url: pathToFileURL(entry).href, specifier: spec.importPath };
  }
  const entry = spec.importPath === pin.entryModule ? entryModulePath : join(root, spec.importPath);
  return {
    driverRoot,
    url: pathToFileURL(entry).href,
    specifier: "./" + relative(driverRoot, entry).replaceAll("\\", "/"),
  };
}

/** Supply candidate texts only. The compiler checks the actual callee and all arguments at run time. */
export async function profiledDriverProgram(root, driverPath, name, args, options) {
  const graph = await resolvedProgram(root, driverPath, [{ name, arity: args.length }], options);
  const probe = fileURLToPath(new URL("../../tests/helpers/observe-function-texts.mjs", import.meta.url));
  const observedFunctionTexts = JSON.parse(
    execFileSync(process.execPath, [probe, driverPath, name, ...args.map(String)], { encoding: "utf8" }),
  );
  return { ...graph, observedFunctionTexts };
}

/** The package graph a generated driver imports. */
export async function resolvedDriverProgram(root, lane, driver, { observeFunctions, privateFs, platform } = {}) {
  // The process id keeps two concurrent runs on one package install from overwriting each other's driver.
  const driverPath = join(root, `.js2-npm-compat-perf-${lane}-${process.pid}.mjs`);
  writeFileSync(driverPath, driver);
  try {
    const arity = NPM_COMPAT_PERF_LANE_ARITY[lane];
    if (observeFunctions) {
      const args = arity === 2 ? [1, 0] : [1];
      return await profiledDriverProgram(root, driverPath, NPM_COMPAT_PERF_BENCHMARK_EXPORT, args, {
        privateFs,
        platform,
      });
    }
    const exports = [{ name: NPM_COMPAT_PERF_BENCHMARK_EXPORT, arity }];
    return await resolvedProgram(root, driverPath, exports, { privateFs, platform });
  } finally {
    rmSync(driverPath, { force: true });
  }
}
