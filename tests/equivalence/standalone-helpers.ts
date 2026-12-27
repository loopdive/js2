// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8057 slice 1) The equivalence suite's compile-and-run helpers on the
 * standalone target — the only WasmGC target once the JS host mode leaves
 * main. Same export names as `./helpers.ts`, so an equivalence file switches
 * by its import path alone.
 *
 * `./helpers.ts` stays on the JS-host (gc) target for the root tests that
 * still import it; slice 2 retargets those, and slice 4 deletes the host
 * variant.
 *
 * Every compile asks for `target: "standalone"` explicitly, plus
 * `hostBridge: "always"` — the harness opt-in the standalone test262 runner
 * uses too: the module stays host-import-free, but exports the boundary
 * readers that let `wrapCompiledExports` turn struct, vec and error results
 * into JS values. A module is instantiated with an EMPTY import object, so a
 * standalone build that still declares a host import fails to link here.
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { WASI } from "node:wasi";
import {
  compile as compileSource,
  compileMulti as compileMultiSource,
  compileProject as compileProjectSource,
  type CompileOptions,
  type CompileResult,
} from "../../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../../src/runtime.js";
import { assertEquivalentWith, evaluateAsJs } from "./helpers.js";
import { isTextBridgeDiagnostic, textBridgePrelude, withTextBridge } from "./standalone-text-bridge.js";

/** The options every equivalence compile runs with; a caller's own options win. */
export const STANDALONE_EQUIVALENCE_OPTIONS = { target: "standalone" } as const;

/**
 * Build once; when a string can cross the boundary, build again with the text
 * bridge prelude appended to the entry. The prelude's own diagnostics are
 * dropped, so a caller's `errors` assertions see only its source's.
 */
async function withBridge(
  build: (prelude: string) => Promise<CompileResult>,
  options: CompileOptions,
  entryName = options.fileName ?? "",
): Promise<CompileResult> {
  const result = await build("");
  // The bridge is the zero-import standalone build's; another target (a
  // caller's `wasi` lane) keeps its plain build.
  if (options.target !== "standalone") return result;
  const prelude = textBridgePrelude(result, entryName);
  if (!prelude) return result;
  const bridged = await build(prelude);
  return { ...bridged, errors: bridged.errors.filter((error) => !isTextBridgeDiagnostic(error.message)) };
}

/** `compile` on the standalone target, with the harness text bridge when a string crosses the boundary. */
export function compile(source: string, options: CompileOptions = {}): Promise<CompileResult> {
  const resolved = { ...STANDALONE_EQUIVALENCE_OPTIONS, ...options };
  return withBridge((prelude) => compileSource(source + prelude, resolved), resolved);
}

/** `compileMulti` on the standalone target; the prelude goes into the entry file. */
export function compileMulti(
  files: Record<string, string>,
  entryFile: string,
  options: CompileOptions = {},
): Promise<CompileResult> {
  const resolved = { ...STANDALONE_EQUIVALENCE_OPTIONS, ...options };
  return withBridge(
    (prelude) => compileMultiSource({ ...files, [entryFile]: files[entryFile] + prelude }, entryFile, resolved),
    resolved,
    entryFile,
  );
}

/**
 * `compileProject` on the standalone target; with the prelude, the build
 * compiles a sibling copy of the entry, so the entry's relative imports still
 * resolve and the file on disk is never rewritten.
 */
export function compileProject(entryFile: string, options: CompileOptions = {}): Promise<CompileResult> {
  const resolved = { ...STANDALONE_EQUIVALENCE_OPTIONS, ...options };
  return withBridge(
    async (prelude) => {
      if (!prelude) return compileProjectSource(entryFile, resolved);
      const bridgedEntry = join(dirname(entryFile), `.text-bridge-${basename(entryFile)}`);
      writeFileSync(bridgedEntry, readFileSync(entryFile, "utf8") + prelude);
      try {
        return await compileProjectSource(bridgedEntry, resolved);
      } finally {
        rmSync(bridgedEntry, { force: true });
      }
    },
    resolved,
    entryFile,
  );
}

/** A standalone module imports nothing: the import object is empty. */
export function buildImports(
  _result?: CompileResult,
): WebAssembly.Imports & { setInstance?: (instance: WebAssembly.Instance) => void } {
  return {};
}

/**
 * The exports as a JS embedder reads them, through the compiled value adapter,
 * with `string` parameters and results carried by the harness text bridge.
 */
export function jsFacingExports(result: CompileResult, instance: WebAssembly.Instance): Record<string, Function> {
  return withTextBridge(result, instance, wrapCompiledExports(result, instance) as Record<string, Function>);
}

/**
 * Instantiate a standalone result with no imports, or run a WASI command's `_start`, and return an
 * instance-shaped `{ exports }` whose functions go through the value adapter.
 */
export async function instantiateWithRuntime(result: CompileResult): Promise<WebAssembly.Instance> {
  const module = new WebAssembly.Module(result.binary as BufferSource);
  if (WebAssembly.Module.exports(module).some(({ name }) => name === "_start")) {
    const wasi = new WASI({ version: "preview1", returnOnExit: true });
    const { instance } = await WebAssembly.instantiate(result.binary, wasi.getImportObject() as WebAssembly.Imports);
    const code = wasi.start(instance);
    if (code !== 0) throw new Error(`the command exited with ${code}`);
    return instance;
  }
  const { instance } = await WebAssembly.instantiate(
    result.binary,
    buildCompiledImports(result, { dateNow: Date.now }),
  );
  return { exports: jsFacingExports(result, instance) } as unknown as WebAssembly.Instance;
}

/** Compile TS source on the standalone target, instantiate it, and return its exports. */
export async function compileToWasm(source: string, options?: CompileOptions): Promise<Record<string, Function>> {
  const result = await compile(source, options);
  if (!result.success) {
    throw new Error(
      `Compile failed:\n${result.errors.map((e) => `  L${e.line}: ${e.message}`).join("\n")}\nWAT:\n${result.wat}`,
    );
  }
  if (!WebAssembly.validate(result.binary)) {
    throw new Error(`Invalid Wasm binary (WebAssembly.validate failed)\nWAT:\n${result.wat}`);
  }
  return (await instantiateWithRuntime(result)).exports as Record<string, Function>;
}

/**
 * The lines a standalone module printed: `console.log` writes to the
 * host-free stdout sink, read back with `__stdout_prepare` / `__stdout_char`.
 */
export function readStandaloneStdout(instance: WebAssembly.Instance): string[] {
  const exports = instance.exports as Record<string, ((index?: number) => number) | undefined>;
  const length = exports.__stdout_prepare?.() ?? 0;
  let sink = "";
  for (let i = 0; i < length; i++) sink += String.fromCharCode(exports.__stdout_char!(i) & 0xffff);
  return sink.split("\n").filter((line) => line.length > 0);
}

/** Test that standalone Wasm output matches native JS output for a set of inputs. */
export function assertEquivalent(
  source: string,
  testCases: { fn: string; args: unknown[]; approx?: boolean }[],
): Promise<void> {
  return assertEquivalentWith(compileToWasm, source, testCases);
}

/** Compiles the program and calls one export of it. */
export async function compileAndRun(
  source: string,
  fnName: string,
  args: ReadonlyArray<string | number | boolean>,
): Promise<unknown> {
  const r = await compile(source);
  if (!r.success) {
    throw new Error(`compile failed: ${r.errors[0]?.message ?? "<unknown>"}`);
  }
  const fn = (await instantiateWithRuntime(r)).exports[fnName] as (...a: unknown[]) => unknown;
  return fn(...args);
}

export { evaluateAsJs };
export { readFileSync } from "node:fs";
export { resolve } from "node:path";

/**
 * `source` with its `test` under the name `testNumber` as well, typed as a
 * number: WASI exports only functions that carry plain data, which an untyped
 * `test` does not.
 */
export function withTestNumber(source: string): string {
  return `${source}\nexport function testNumber() { return Number(test()); }`;
}
