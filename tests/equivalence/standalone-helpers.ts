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
import { compile as compileSource, type CompileOptions, type CompileResult } from "../../src/index.js";
import { wrapCompiledExports } from "../../src/runtime.js";
import { assertEquivalentWith, evaluateAsJs } from "./helpers.js";
import { textBridgePrelude, withTextBridge } from "./standalone-text-bridge.js";

/** The options every equivalence compile runs with; a caller's own options win. */
export const STANDALONE_EQUIVALENCE_OPTIONS = { target: "standalone", hostBridge: "always" } as const;

/** `compile` on the standalone target, with the harness text bridge when a string crosses the boundary. */
export async function compile(source: string, options: CompileOptions = {}): Promise<CompileResult> {
  const resolved = { ...STANDALONE_EQUIVALENCE_OPTIONS, ...options };
  const result = await compileSource(source, resolved);
  // The prelude is TypeScript; a JavaScript entry keeps its plain build.
  const prelude = /\.[cm]?js$/.test(resolved.fileName ?? "") ? undefined : textBridgePrelude(result);
  return prelude ? compileSource(source + prelude, resolved) : result;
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
 * Instantiate a standalone result with no imports and return an
 * instance-shaped `{ exports }` whose functions go through the value adapter.
 */
export async function instantiateWithRuntime(result: CompileResult): Promise<WebAssembly.Instance> {
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  return { exports: jsFacingExports(result, instance) } as unknown as WebAssembly.Instance;
}

/** Compile TS source on the standalone target, instantiate it, and return its exports. */
export async function compileToWasm(source: string): Promise<Record<string, Function>> {
  const result = await compile(source);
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

/**
 * The `ir-slice*` IR-vs-legacy pairs: compile with `{ experimentalIR }` on the
 * standalone target, then call one export with the given args.
 */
export async function compileAndRunIRVariant(
  source: string,
  fnName: string,
  args: ReadonlyArray<string | number | boolean>,
  experimentalIR: boolean,
): Promise<unknown> {
  const r = await compile(source, { experimentalIR });
  if (!r.success) {
    throw new Error(`compile failed: ${r.errors[0]?.message ?? "<unknown>"}`);
  }
  const fn = (await instantiateWithRuntime(r)).exports[fnName] as (...a: unknown[]) => unknown;
  return fn(...args);
}

export { evaluateAsJs };
export { readFileSync } from "node:fs";
export { resolve } from "node:path";
