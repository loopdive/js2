// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Eval in compiled code cannot reach the host realm. The JS-host lane once met this by running `eval` /
 * `new Function` strings in a Worker behind `__extern_eval`, `__extern_direct_eval` and `__extern_new_function`;
 * #6979 S7 removed those imports. Dynamic code now runs in the native runtime-eval provider (`js2wasm:runtime-eval`),
 * a separate Wasm instance, so this file asserts the same isolation against that path.
 *
 * The behaviour rows need the interpreter provider, which `node scripts/build-runtime-eval-provider.mjs` builds into
 * `.test262-cache`. Compiling it here does not fit a vitest fork's heap, so without the cached build they skip, as
 * the QuickJS-backed rows elsewhere do.
 */

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  RUNTIME_EVAL_IMPORT_MODULE,
  buildRuntimeEvalProviderSource,
  computeCompilerBundleHash,
  defaultRuntimeEvalProviderCacheDir,
  instantiateRuntimeEvalNamespace,
  readCachedRuntimeEvalProvider,
  runtimeEvalProviderCacheKey,
} from "../scripts/runtime-eval-provider.mjs";
import { type CompileResult, compile } from "../src/index.js";
import { buildImports, wrapExports } from "../src/runtime.js";

const MAIN_ONLY = "__js2wasm_eval_main_only__";
const EVAL_ONLY = "__js2wasm_eval_only__";
const REMOVED_HOST_EVAL_IMPORTS = ["__extern_eval", "__extern_direct_eval", "__extern_new_function"];

const SOURCE = `
  export function evalSource(source: any): any {
    return (0, eval)(source);
  }

  export function evalObjectProperty(source: any): any {
    const object: any = (0, eval)(source);
    return object.answer;
  }

  export function evalAndCall(source: any, value: any): any {
    const fn: any = (0, eval)(source);
    return fn(value);
  }

  export function makeFunction(body: any): any {
    const fn: any = new Function("value", body);
    return fn(41);
  }

  export function directEvalLocal(source: any): any {
    let value: any = 40;
    const result: any = eval(source);
    return value * 100 + result;
  }

  export function directEvalClosure(source: any): any {
    let value: any = 40;
    const fn: any = eval(source);
    value = 41;
    return fn();
  }

  export function directEvalWriteBeforeThrow(source: any): any {
    let value: any = 40;
    try {
      eval(source);
    } catch {}
    return value;
  }

  export function directEvalMissing(source: any): any {
    return eval(source);
  }

  export function directEvalFunctionReassignment(source: any): number {
    function fn(): number { return 1; }
    const original: any = fn;
    if (original() !== 1) return 100;
    eval(source);
    const current: any = fn;
    return current();
  }

  export function catchesSyntaxError(source: any): number {
    try {
      (0, eval)(source);
      return 0;
    } catch (error: any) {
      return error instanceof SyntaxError ? 1 : 2;
    }
  }
`;

const providerBinary = readCachedRuntimeEvalProvider(
  defaultRuntimeEvalProviderCacheDir(),
  runtimeEvalProviderCacheKey(buildRuntimeEvalProviderSource(), computeCompilerBundleHash()),
);
const provider = providerBinary ? new WebAssembly.Module(providerBinary) : undefined;

/** Both direct-eval lowerings: the default (`legacy`) and `reified-host`, which promotes caller locals to cells. */
const LOWERINGS = [{ directEval: "legacy" }, { directEval: "reified-host" }] as const;
const compiled = new Map<string, CompileResult>();

beforeAll(async () => {
  for (const options of LOWERINGS) {
    const result = await compile(SOURCE, { skipSemanticDiagnostics: true, ...options });
    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    compiled.set(options.directEval, result);
  }
});

afterEach(() => {
  delete (globalThis as Record<string, unknown>)[MAIN_ONLY];
  delete (globalThis as Record<string, unknown>)[EVAL_ONLY];
});

async function instantiate(result: CompileResult): Promise<Record<string, Function>> {
  const imports = buildImports(result.imports, undefined, result.stringPool);
  const { instance } = await WebAssembly.instantiate(result.binary, {
    ...imports,
    [RUNTIME_EVAL_IMPORT_MODULE]: instantiateRuntimeEvalNamespace(provider!),
  } as WebAssembly.Imports);
  imports.setInstance?.(instance);
  return wrapExports(instance, { signatures: result.exportSignatures });
}

describe("compiled eval call sites", () => {
  it.each(LOWERINGS)(
    "import the native runtime-eval provider, not the removed host-eval imports ($directEval)",
    ({ directEval }) => {
      const imports = WebAssembly.Module.imports(new WebAssembly.Module(compiled.get(directEval)!.binary));
      for (const removed of REMOVED_HOST_EVAL_IMPORTS)
        expect(imports.map((entry) => entry.name)).not.toContain(removed);
      expect(imports.map((entry) => entry.module)).toContain(RUNTIME_EVAL_IMPORT_MODULE);
    },
  );

  it("keeps the default direct-eval lowering identical to the explicit legacy one", async () => {
    const source = `export function run(source: any): any { let value: any = 1; return eval(source); }`;
    const implicit = await compile(source, { skipSemanticDiagnostics: true });
    const explicit = await compile(source, { skipSemanticDiagnostics: true, directEval: "legacy" });

    expect(implicit.success).toBe(true);
    expect(explicit.success).toBe(true);
    expect(Buffer.from(explicit.binary)).toEqual(Buffer.from(implicit.binary));
  });
});

describe.skipIf(!provider).each(LOWERINGS)(
  "eval in compiled code stays out of the host realm ($directEval)",
  ({ directEval }) => {
    const instantiateLowering = () => instantiate(compiled.get(directEval)!);

    it("does not see host globals, and its own globals do not reach the host", async () => {
      (globalThis as Record<string, unknown>)[MAIN_ONLY] = 91;
      const exports = await instantiateLowering();

      expect(exports.evalSource(`typeof globalThis.${MAIN_ONLY}`)).toBe("undefined");
      expect(exports.evalSource(`globalThis.${EVAL_ONLY} = 41; globalThis.${EVAL_ONLY}`)).toBe(41);
      expect(exports.evalSource(`globalThis.${EVAL_ONLY} + 1`)).toBe(42);
      expect((globalThis as Record<string, unknown>)[MAIN_ONLY]).toBe(91);
      expect((globalThis as Record<string, unknown>)[EVAL_ONLY]).toBeUndefined();
    });

    it("hands eval-made objects and functions back to compiled code synchronously", async () => {
      const exports = await instantiateLowering();

      expect(exports.evalObjectProperty("({ answer: 42 })")).toBe(42);
      expect(exports.evalAndCall("(value) => value + 1", 41)).toBe(42);
      exports.evalSource(`globalThis.${EVAL_ONLY} = 1`);
      expect(exports.makeFunction(`return value + globalThis.${EVAL_ONLY}`)).toBe(42);
      expect(exports.evalSource(41)).toBe(41);
    });

    it("keeps direct-eval cells live in the compiled instance", async () => {
      const exports = await instantiateLowering();

      expect(exports.directEvalLocal("value = value + 2; value")).toBe(4242);
      expect(exports.directEvalClosure("() => ++value")).toBe(42);
      expect(exports.directEvalWriteBeforeThrow("value = 42; throw new Error('after write')")).toBe(42);
      expect(exports.directEvalFunctionReassignment("fn = function(){ return 9; }")).toBe(9);
      expect(() => exports.directEvalMissing("missingDirectEvalName")).toThrowError(
        expect.objectContaining({ name: "ReferenceError" }),
      );
    });

    it("reports standard errors to compiled catch and to the host", async () => {
      const exports = await instantiateLowering();

      expect(exports.catchesSyntaxError("@")).toBe(1);
      expect(() => exports.evalSource("throw new RangeError('isolated boom')")).toThrowError(
        expect.objectContaining({ name: "RangeError", message: "isolated boom" }),
      );
    });
  },
);
