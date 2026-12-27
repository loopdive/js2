import ts from "typescript";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect } from "vitest";
import { compile, type CompileResult } from "../../src/index.js";
import { buildImports as buildRuntimeImports, wrapCompiledExports } from "../../src/runtime.js";

/**
 * (#6708) Since S6 the default policy is native-first: string (and other
 * boundary) results cross through the compiled JS value adapter, exactly as a
 * real embedder sees them. The host-assisted profile keeps the raw exports.
 */
function jsFacingExports(result: CompileResult, instance: WebAssembly.Instance): Record<string, Function> {
  return result.targetProfile?.semanticProviders === "native-first"
    ? (wrapCompiledExports(result, instance) as Record<string, Function>)
    : (instance.exports as Record<string, Function>);
}

/** The host's services for a compiled result, with `setInstance`, which lets them call the instance. */
export function buildImports(
  result: CompileResult,
  deps?: Record<string, unknown>,
): WebAssembly.Imports & { setInstance: (instance: WebAssembly.Instance) => void } {
  const { env, setInstance } = buildRuntimeImports(result.imports, deps);
  return Object.defineProperty({ env }, "setInstance", { value: setInstance }) as unknown as WebAssembly.Imports & {
    setInstance: (instance: WebAssembly.Instance) => void;
  };
}

/** Instantiates a compiled result. `deps` are the embedder's functions, such as `dateNow`. */
export async function instantiateWithRuntime(result: CompileResult, deps?: Record<string, unknown>) {
  const imports = buildImports(result, deps);
  const { instance } = await WebAssembly.instantiate(result.binary, imports);
  imports.setInstance(instance);
  if (result.targetProfile?.semanticProviders !== "native-first") return instance;
  return { exports: jsFacingExports(result, instance) } as unknown as WebAssembly.Instance;
}

/**
 * Compile TS source to Wasm, instantiate it, and return exports.
 */
export async function compileToWasm(source: string) {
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
 * Transpile TS source to JS and evaluate it, returning exported functions.
 * Uses TypeScript's transpileModule to strip types, then evaluates as JS.
 */
export function evaluateAsJs(source: string): Record<string, Function> {
  const jsOutput = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  });

  const exports: Record<string, unknown> = {};
  const module = { exports };
  const fn = new Function("exports", "module", "Math", jsOutput.outputText);
  fn(exports, module, Math);
  return exports as Record<string, Function>;
}

/**
 * Test that Wasm output matches native JS output for a set of inputs.
 */
export async function assertEquivalent(source: string, testCases: { fn: string; args: unknown[]; approx?: boolean }[]) {
  return assertEquivalentWith(compileToWasm, source, testCases);
}

/** {@link assertEquivalent} with the compile-and-instantiate step supplied (#8057: standalone-helpers.ts). */
export async function assertEquivalentWith(
  compileSource: (source: string) => Promise<Record<string, Function>>,
  source: string,
  testCases: { fn: string; args: unknown[]; approx?: boolean }[],
) {
  const wasmExports = await compileSource(source);
  const jsExports = evaluateAsJs(source);

  for (const { fn, args, approx } of testCases) {
    const wasmResult = wasmExports[fn]!(...args);
    const jsResult = jsExports[fn]!(...args);

    if (approx) {
      expect(wasmResult).toBeCloseTo(jsResult as number, 3);
    } else {
      expect(wasmResult).toBe(jsResult);
    }
  }
}

// Re-export for convenience
export { compile, readFileSync, resolve };
