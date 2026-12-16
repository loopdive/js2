// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#8054) The playground benchmark kernels the sidebar charts measure, compiled on the Prepared whole-program path.
 *
 * A playground example also exports a DOM-rendering `main` and imports its UI helpers. Neither is measured, and the
 * Prepared path has no DOM capability yet (#8053), so the kernels are compiled without them: the statements of the
 * example minus its imports and `main`. The JS lane runs the same kernels.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as ts from "typescript";
import { compilePreparedBenchmark, stripTypes, typedEntryProgram } from "../compiler-bundle.mjs";

export const PLAYGROUND_WASM_OPTIMIZE_LEVEL = 4;

/**
 * @param {string} root repository root
 * @param {string} path example path under `website/playground`, e.g. `examples/benchmarks/fib.ts`
 */
export function playgroundKernelSource(root, path) {
  const source = readFileSync(resolve(root, "website", "playground", path), "utf8");
  return ts
    .createSourceFile(path, source, ts.ScriptTarget.Latest, true)
    .statements.filter(
      (statement) =>
        !ts.isImportDeclaration(statement) && !(ts.isFunctionDeclaration(statement) && statement.name?.text === "main"),
    )
    .map((statement) => statement.getFullText())
    .join("\n");
}

/**
 * Compile one kernel export host-free (Prepared standalone, wasm-opt O4 to a fixpoint). A refusal or an
 * unoptimizable binary throws with the Prepared path's own message: the sidebar artifact publishes every chart
 * entry or none.
 *
 * @param {string} kernel TypeScript kernel source (see `playgroundKernelSource`)
 * @param {string} exportName the niladic number export to measure
 */
export async function compilePlaygroundKernel(kernel, exportName) {
  const build = await compilePreparedBenchmark(
    typedEntryProgram(stripTypes(kernel), [{ name: exportName, arity: 0 }]),
    {
      target: "standalone",
      optimizeLevel: PLAYGROUND_WASM_OPTIMIZE_LEVEL,
      optimizePasses: 4,
    },
  );
  if (!build.ok) throw new Error(`Prepared path refused ${exportName} (${build.stage}): ${build.error}`);
  if (!build.optimized) {
    throw new Error(`wasm-opt optimization is required for ${exportName}: ${build.optimizeWarning ?? "no change"}`);
  }
  return build;
}
