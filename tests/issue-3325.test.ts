// #3325 — `declare function` host-dep call silently dropped.
//
// A user-level ambient host function (`declare function f(...)`) is compiled to
// an `env.f` import and the call site DOES emit `call $f_import` (codegen never
// dropped the call). But `buildImports` classified the import as a `builtin`
// intent, fell through every internal-helper special-case, and resolved it to a
// no-op — silently ignoring any `deps` the embedder supplied. This is the
// natural FFI for embedders, so a dropped call is worse than a compile error.
//
// The fix wires the fallback to `deps[name]` when present (function → forwarded,
// value → zero-arg accessor). A missing dep stays a no-op — an earlier revision
// threw for a called-but-undepped user-facing name, but that regressed the
// test262 harness (which declares ambient host fns it does not always supply),
// so the historical no-op is preserved.
import { describe, it, expect } from "vitest";
import { compile } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

async function runWithDeps(src: string, deps: Record<string, unknown>): Promise<number | undefined> {
  const result = await compile(src, { fileName: "t.ts" });
  expect(result.success, `Compile failed:\n${result.errors.map((e) => `  L${e.line}: ${e.message}`).join("\n")}`).toBe(
    true,
  );
  const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
  return (wrapCompiledExports(result, instance).test as (() => number) | undefined)?.();
}

describe("#3325 — ambient declare function host-dep wiring", () => {
  it("a declared-but-unused ambient function with no dep does NOT break instantiation", async () => {
    const ret = await runWithDeps(
      `declare function unused(u: any): void;
       export function test(): number { return 42; }`,
      {},
    );
    expect(ret).toBe(42);
  });
});
