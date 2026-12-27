// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#8054) The playground benchmark kernels the sidebar charts measure, compiled on the Prepared whole-program path.
 *
 * A playground example also exports a DOM-rendering `main` and imports its UI helpers. Neither is measured, and the
 * Prepared path has no DOM capability yet (#8053), so the kernels are compiled without them: the statements of the
 * example minus its imports and `main`. The JS lane runs the same kernels.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import * as ts from "typescript";
import { compilePreparedBenchmark, LINEAR_COMPILE, stripTypes, typedEntryProgram } from "../compiler-bundle.mjs";
import { instantiateKernel } from "./host-free-wasm.mjs";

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
 * Compile one kernel export host-free (Prepared, wasm-opt O4 to a fixpoint). A refusal or an
 * unoptimizable binary throws with the Prepared path's own message.
 *
 * @param {string} kernel TypeScript kernel source (see `playgroundKernelSource`)
 * @param {string} exportName the niladic number export to measure
 * @param {object} compile the target, as `compilePreparedBenchmark` takes it
 */
async function compilePlaygroundKernel(kernel, exportName, compile) {
  const build = await compilePreparedBenchmark(
    typedEntryProgram(stripTypes(kernel), [{ name: exportName, arity: 0 }]),
    {
      ...compile,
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

/** The kernel module as a script body: its imports and `export` keywords removed. */
export function stripImportsAndExports(source) {
  return source.replace(/^\s*import\s+[^;]+;\s*$/gm, "").replace(/^export\s+/gm, "");
}

/**
 * The JS lane's factory: the kernel as a script returning `{ [exportName] }`. `forceOptimized` makes the factory tier
 * the export up to TurboFan before returning it (warm chart; needs `--allow-natives-syntax` where it runs, so the
 * in-process smoke test uses the plain factory).
 *
 * `%PrepareFunctionForOptimization` must come before `%OptimizeFunctionOnNextCall`: outside fuzzing mode V8's
 * `CanOptimizeFunction` CHECKs that the function was marked for manual optimization and V8_Fatal()s otherwise
 * (`src/runtime/runtime-test.cc`); CI's Node 26 crashed on fib.ts without it.
 */
function jsFactorySource(kernel, exportName, forceOptimized) {
  const transpiled = ts.transpileModule(stripImportsAndExports(kernel), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.None,
    },
  }).outputText;
  const tierUp = forceOptimized
    ? `%PrepareFunctionForOptimization(${exportName});\n${exportName}();\n%OptimizeFunctionOnNextCall(${exportName});\n${exportName}();\n`
    : "";
  return `${transpiled}\n${tierUp}return { ${exportName} };`;
}

function smokeTest(fn) {
  try {
    return fn();
  } catch (err) {
    throw new Error(`benchmark export threw during smoke test: ${err.message || err}`);
  }
}

/**
 * Compile one kernel export and check in process that the Wasm export and the JS kernel return the same number. The
 * check is a sanity gate, not a measurement: it runs under the caller's own V8 flags. A JS kernel that returns anything
 * but a number fails here, because the typed entry would coerce it with `Number(...)` and the two lanes would no
 * longer compute the same thing. Every generator that publishes a kernel module goes through here.
 *
 * @param {string} kernel TypeScript kernel source (see `playgroundKernelSource`)
 * @param {string} exportName the niladic number export to measure
 * @param {string} label the kernel's name in error messages
 * @param {object} [compile] the target, WasmGC when omitted
 */
export async function compileCheckedKernel(kernel, exportName, label, compile = { target: "standalone" }) {
  const build = await compilePlaygroundKernel(kernel, exportName, compile);
  const wasmValue = smokeTest(await instantiateKernel(build.binary, exportName));
  const jsValue = smokeTest(new Function(jsFactorySource(kernel, exportName, false))()[exportName]);
  if (typeof jsValue !== "number") {
    throw new Error(`JS kernel ${exportName} in ${label} returns a ${typeof jsValue}, not a number`);
  }
  if (!Object.is(wasmValue, jsValue)) {
    throw new Error(`Value mismatch for ${label}: Wasm=${wasmValue}, JS=${jsValue}`);
  }
  return build;
}

/**
 * Compile and check one chart entry (`compileCheckedKernel`), for WasmGC and for linear memory, then write the
 * artifacts the measurement child loads.
 *
 * @param {string} root repository root
 * @param {{ path: string, exportName: string }} entry
 * @param {string} artifactDir directory for `<slug>.wasm`, `<slug>.linear.wasm` and `<slug>.factory.js`
 * @param {{ forceOptimizedJs: boolean }} options
 */
export async function preparePlaygroundArtifacts(root, entry, artifactDir, { forceOptimizedJs }) {
  const kernel = playgroundKernelSource(root, entry.path);
  const { binary } = await compileCheckedKernel(kernel, entry.exportName, entry.path);
  const linear = await compileCheckedKernel(kernel, entry.exportName, entry.path, LINEAR_COMPILE);
  const slug = entry.path.replace(/[^a-z0-9]+/gi, "_");
  const wasmPath = resolve(artifactDir, `${slug}.wasm`);
  const linearPath = resolve(artifactDir, `${slug}.linear.wasm`);
  const jsSourcePath = resolve(artifactDir, `${slug}.factory.js`);
  writeFileSync(wasmPath, binary);
  writeFileSync(linearPath, linear.binary);
  writeFileSync(jsSourcePath, jsFactorySource(kernel, entry.exportName, forceOptimizedJs));
  return { wasmPath, linearPath, jsSourcePath };
}
