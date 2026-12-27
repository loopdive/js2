// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7343) A `Function` value in an inert position is not dynamic code. Both
// places that ask "can this mention run code" read ONE predicate
// (`src/shared/function-mention.ts`): dead-binding elision, where a site keeps
// an unused `eval` shim alive, and the runtime-eval boundary plan, where a site
// is an `intrinsic-value` site that links the runtime-eval provider.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

/**
 * The dependency the known limit rests on. A function value's inherited `.constructor` is `%Function%` in the
 * language, but this compiler cannot evaluate source through it: the call throws, and no `js2wasm:runtime-eval`
 * import is linked. IF THIS ROW EVER STARTS ANSWERING 1 (the source ran), stores into `Function` /
 * `Function.prototype` must become sites (#7343, "Follow-ups"), or `INERT_TODAY_KNOWN_LIMIT` hands out `%Function%`.
 */
describe("#7343 — FN_CONSTRUCTOR_EVALUATES: a function's inherited constructor cannot evaluate source today", () => {
  const source = `var r = 0;
try { var v = (function () {}).constructor("return 7;")(); r = v === 7 ? 1 : 2; } catch (e) { r = 3; }
export function probe() { return r; }`;
  it("the call throws (3), with no runtime-eval import", async () => {
    const result = await compile(source, {
      fileName: "probe.js",
      allowJs: true,
      skipSemanticDiagnostics: true,
    });
    expect(result.success).toBe(true);
    const modules = WebAssembly.Module.imports(new WebAssembly.Module(result.binary)).map((entry) => entry.module);
    expect(modules).not.toContain("js2wasm:runtime-eval");
    const { instance } = await WebAssembly.instantiate(result.binary, result.importObject ?? {});
    (instance.exports.__module_init as (() => void) | undefined)?.();
    expect((instance.exports.probe as () => number)()).toBe(3);
  }, 60_000);
});
