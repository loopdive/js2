// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8054) The programs the npm-compat perf lanes hand to the Prepared path: a driver beside its package, behind the
// typed TS entry.
import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { keyedProjectGraph, ModuleResolver, resolveAllImports } from "../../src/index.ts";
import { typedEntryProgram } from "../../src/benchmarks/prepared-compile.ts";
import { runtimeInputDriver } from "../../tests/dogfood/acorn-runtime-input.mjs";
import {
  NPM_COMPAT_PERF_BENCHMARK_EXPORT,
  NPM_COMPAT_PERF_LANE_ARITY,
} from "../../tests/dogfood/npm-compat-perf-specs.mjs";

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

/**
 * The package graph a generated driver imports, resolved from disk as `compileProject` resolves it (standalone: ESM
 * `exports` maps, the CJS rewrite, the `process.env` fold) and keyed with its import edges (`keyedProjectGraph`), so a
 * bare specifier such as `import { twice } from "dep"` reaches the file the resolver found. The driver sits behind the
 * typed TS entry under its own key.
 */
export function resolvedDriverProgram(root, lane, driver) {
  // The process id keeps two concurrent runs on one package install from overwriting each other's driver.
  const driverPath = join(root, `.js2-npm-compat-perf-${lane}-${process.pid}.mjs`);
  writeFileSync(driverPath, driver);
  try {
    const resolver = new ModuleResolver(root, { allowJs: true, target: "standalone" });
    const entry = resolver.canonicalize(driverPath);
    const graph = resolveAllImports(entry, resolver);
    const [unresolved] = resolver.getDiagnostics();
    if (unresolved) throw new Error(`${unresolved.file}:${unresolved.line}: ${unresolved.message}`);
    const { files, fileKeys, projectResolutions } = keyedProjectGraph(graph, dirname(entry), resolver);
    // The driver is a dot file in the root, so its key is its file name and the typed entry imports it as such.
    const driverKey = fileKeys.get(entry);
    const typed = typedEntryProgram(
      files[driverKey],
      [{ name: NPM_COMPAT_PERF_BENCHMARK_EXPORT, arity: NPM_COMPAT_PERF_LANE_ARITY[lane] }],
      driverKey,
    );
    return { ...typed, files: { ...files, ...typed.files }, projectResolutions };
  } finally {
    rmSync(driverPath, { force: true });
  }
}
