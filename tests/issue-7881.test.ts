// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #7881 — on a host-free target, the reflective forms of the global `eval` must reach the runtime-eval provider.
 *
 * `eval.call(t, s)`, `eval.apply(t, args)` and `eval.bind(t, …)(…)` are indirect evals. They resolved their receiver to
 * the ambient `declare function eval` and linked `env::eval`, which the embedder binds to its own realm's eval, so the
 * `dynamicCode: "deny"` policy (#7865, enforced on the `js2wasm:runtime-eval` namespace) never saw them. The JS-host
 * target is unchanged (its fix needs the JS-host owner's OK).
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  RUNTIME_EVAL_PROVIDER_COMPILE_OPTIONS,
  buildRuntimeEvalRefusalProviderSource,
  instantiateRuntimeEvalNamespace,
} from "../scripts/runtime-eval-provider.mjs";
import { compile } from "../src/index.js";
import { type BuildImportsOptions, buildImports, wrapExports } from "../src/runtime.js";
import { DYNAMIC_CODE_DENIED_MESSAGE } from "../src/runtime/dynamic-code-policy.js";
import { RUNTIME_EVAL_IMPORT_MODULE } from "../src/shared/contracts/runtime-eval-abi.js";

const FORMS = [
  ["eval.call", "eval.call(null, s)"],
  ["eval.apply with a literal list", "eval.apply(null, [s])"],
  ["eval.apply with an array-like value", "eval.apply(null, list)"],
  ["an immediate eval.bind", "eval.bind(null)(s)"],
  ["an eval.bind with a partial argument", "eval.bind(null, s)()"],
  // (#7893) Forms the #7881 review found leaking on main too: they resolve the receiver the same way.
  ["Function.prototype.call.call on eval", "Function.prototype.call.call(eval, null, s)"],
  ["eval.call in a class method", "new (class { m(x: any): any { return eval.call(null, x); } })().m(s)"],
  ["eval.call in a closure", "((x: any): any => eval.call(null, x))(s)"],
] as const;

const sourceOf = (form: string) => `export function f(s: any): any { const list: any = [s]; return ${form}; }`;

async function compileStandalone(form: string, runtimeEvalProvider?: boolean) {
  const result = await compile(sourceOf(form), {
    fileName: "issue-7881.ts",
    target: "standalone",
    runtimeEvalProvider,
  });
  expect(result.success, result.errors.map((e) => e.message).join("\n")).toBe(true);
  return result;
}

const importsOf = (binary: Uint8Array) =>
  WebAssembly.Module.imports(new WebAssembly.Module(binary)).map((i) => `${i.module}::${i.name}`);

let refusal: WebAssembly.Module;

beforeAll(async () => {
  const provider = await compile(buildRuntimeEvalRefusalProviderSource(), {
    ...RUNTIME_EVAL_PROVIDER_COMPILE_OPTIONS,
    fileName: "issue-7881-refusal-provider.ts",
  });
  expect(provider.success, JSON.stringify(provider.errors)).toBe(true);
  refusal = new WebAssembly.Module(provider.binary);
});

async function run(form: string, options?: BuildImportsOptions): Promise<() => unknown> {
  const compiled = await compileStandalone(form);
  const imports = buildImports(compiled.imports, globalThis as Record<string, unknown>, compiled.stringPool, options);
  const { instance } = await WebAssembly.instantiate(compiled.binary, imports as unknown as WebAssembly.Imports);
  imports.setInstance?.(instance);
  const exports = wrapExports(instance, { signatures: compiled.exportSignatures });
  return () => exports.f("globalThis.__issue7881 = 1; 40 + 2");
}

describe("#7881 reflective eval on standalone goes through js2wasm:runtime-eval", () => {
  it.each(FORMS)("%s links the provider namespace, never env::eval", async (_name, form) => {
    const imports = importsOf((await compileStandalone(form)).binary);
    expect(imports).not.toContain("env::eval");
    expect(imports).toContain(`${RUNTIME_EVAL_IMPORT_MODULE}::__runtime_indirect_eval`);
  });

  it.each(FORMS)("%s is refused by the default deny policy, with the host's eval in reach", async (_name, form) => {
    const call = await run(form);
    (globalThis as Record<string, unknown>).__issue7881 = undefined;
    expect(call).toThrowError(expect.objectContaining({ name: "EvalError", message: DYNAMIC_CODE_DENIED_MESSAGE }));
    expect((globalThis as Record<string, unknown>).__issue7881).toBeUndefined();
  });

  describe("an allowing policy", () => {
    const allow = () =>
      ({ dynamicCode: "native", runtimeEvalProvider: instantiateRuntimeEvalNamespace(refusal) }) as const;
    // A thrown Wasm GC object is opaque, so each outcome is classified. These rows prove the call is neither denied nor
    // a trap: the refusal provider throws a module error for every call, as an in-module TypeError would. That the call
    // reaches the provider at all is proven by the link and deny rows above (only `js2wasm:runtime-eval` is linked).
    const outcome = async (form: string) => {
      try {
        return `returned ${String((await run(form, allow()))())}`;
      } catch (thrown) {
        if (thrown instanceof WebAssembly.RuntimeError) return `trapped: ${thrown.message}`;
        return thrown instanceof Error && thrown.message === DYNAMIC_CODE_DENIED_MESSAGE ? "denied" : "provider threw";
      }
    };
    let control: string;
    beforeAll(async () => {
      control = await outcome("(0, eval)(s)");
    });

    it("lets the plain indirect eval reach the provider", () => {
      expect(control).toBe("provider threw");
    });

    it.each(FORMS)("lets %s reach the provider, as (0, eval)(s) does", async (_name, form) => {
      expect(await outcome(form)).toBe("provider threw");
      expect(control).toBe("provider threw");
    });
  });

  it.each(FORMS)("%s imports nothing when no provider will be linked", async (_name, form) => {
    expect(importsOf((await compileStandalone(form, false)).binary)).toEqual([]);
  });
});
