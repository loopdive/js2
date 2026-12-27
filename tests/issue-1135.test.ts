// Issue #1135: rest-destructuring of Wasm-constructed arrays after setExports.
// See plan/issues/ready/1135.md for the root cause.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

async function run(code: string, opts: { skipSemanticDiagnostics?: boolean } = {}): Promise<number> {
  const r = await compile(code, { fileName: "t.ts", ...opts });
  if (!r.success) throw new Error(`compile failed: ${r.errors[0]?.message}`);
  const { instance } = await WebAssembly.instantiate(r.binary, r.importObject);
  const ret = (wrapCompiledExports(r, instance) as { main: () => unknown }).main();
  return Number(ret);
}
