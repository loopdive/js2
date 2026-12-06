// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #7865 — `buildImports(..., { dynamicCode: "deny" })` (the default) must stop a compiled module's dynamic code.
 *
 * Since #6979 S7 a module's `eval` / `new Function` run only in the linked `js2wasm:runtime-eval` provider, and
 * `buildImports` validated the policy without applying it: an embedder that linked a provider got eval under `deny`.
 * `buildImports` now supplies that namespace itself — throwing stubs under `deny`, the `runtimeEvalProvider` it is
 * given under any other policy.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  RUNTIME_EVAL_IMPORT_MODULE,
  RUNTIME_EVAL_PROVIDER_COMPILE_OPTIONS,
  buildRuntimeEvalRefusalProviderSource,
  instantiateRuntimeEvalNamespace,
} from "../scripts/runtime-eval-provider.mjs";
import { type CompileResult, compile } from "../src/index.js";
import { type BuildImportsOptions, buildImports, wrapExports } from "../src/runtime.js";
import { DYNAMIC_CODE_DENIED_MESSAGE } from "../src/runtime/dynamic-code-policy.js";
import { RUNTIME_EVAL_ABI_NAMES } from "../src/shared/contracts/runtime-eval-abi.js";

const SOURCE = `
  export function indirect(source: any): any { return (0, eval)(source); }
  export function direct(source: any): any { let value: any = 1; return eval(source); }
  export function fn(body: any): any { const f: any = new Function("value", body); return f(41); }
  export function caught(source: any): any {
    try { (0, eval)(source); return "not thrown"; } catch (error: any) { return error.name + ": " + error.message; }
  }
`;

let compiled: CompileResult;
let refusal: WebAssembly.Module;

beforeAll(async () => {
  compiled = await compile(SOURCE, { skipSemanticDiagnostics: true });
  expect(compiled.success, compiled.errors.map((e) => e.message).join("\n")).toBe(true);
  const provider = await compile(buildRuntimeEvalRefusalProviderSource(), {
    ...RUNTIME_EVAL_PROVIDER_COMPILE_OPTIONS,
    fileName: "issue-7865-refusal-provider.ts",
  });
  expect(provider.success, JSON.stringify(provider.errors)).toBe(true);
  refusal = new WebAssembly.Module(provider.binary);
});

async function instantiate(options?: BuildImportsOptions): Promise<Record<string, Function>> {
  const imports = buildImports(compiled.imports, undefined, compiled.stringPool, options);
  const { instance } = await WebAssembly.instantiate(compiled.binary, imports as unknown as WebAssembly.Imports);
  imports.setInstance?.(instance);
  return wrapExports(instance, { signatures: compiled.exportSignatures });
}

describe("#7865 dynamicCode policy reaches the native eval path", () => {
  it("the scripts' provider namespace speaks the shared ABI", () => {
    expect(Object.keys(instantiateRuntimeEvalNamespace(refusal)).sort()).toEqual([...RUNTIME_EVAL_ABI_NAMES].sort());
  });

  it.each([
    ["the default policy", false],
    ["an explicit deny with a provider given", true],
  ])("%s refuses every dynamic-code form with the deny EvalError", async (_name, withProvider) => {
    const exports = await instantiate(
      withProvider ? { dynamicCode: "deny", runtimeEvalProvider: instantiateRuntimeEvalNamespace(refusal) } : undefined,
    );
    const denied = expect.objectContaining({ name: "EvalError", message: DYNAMIC_CODE_DENIED_MESSAGE });
    expect(() => exports.indirect("1 + 1")).toThrowError(denied);
    expect(() => exports.direct("value + 1")).toThrowError(denied);
    expect(() => exports.fn("return value + 1")).toThrowError(denied);
    // The program's own catch sees it. (A host error crossing into the module is not `instanceof` the module's
    // EvalError; the provider's errors behave the same.)
    expect(exports.caught("1 + 1")).toBe(`EvalError: ${DYNAMIC_CODE_DENIED_MESSAGE}`);
  });

  it("an allowing policy links the provider it is given", async () => {
    const exports = await instantiate({
      dynamicCode: "native",
      runtimeEvalProvider: instantiateRuntimeEvalNamespace(refusal),
    });
    expect(() => exports.indirect("1 + 1")).toThrowError(/not supported in this standalone build/);
  });

  it("an allowing policy without a provider leaves the namespace to the embedder", () => {
    const imports = buildImports(compiled.imports, undefined, compiled.stringPool, { dynamicCode: "native" });
    expect(Object.keys(imports)).not.toContain(RUNTIME_EVAL_IMPORT_MODULE);
  });

  it("an unknown policy still throws", () => {
    expect(() =>
      buildImports(compiled.imports, undefined, compiled.stringPool, {
        dynamicCode: "allow" as BuildImportsOptions["dynamicCode"],
      }),
    ).toThrow(/unknown dynamicCode policy/);
  });
});
