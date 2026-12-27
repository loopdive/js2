import { describe, it, expect } from "vitest";
import { compile } from "../src/index.ts";
import { wrapCompiledExports } from "../src/runtime.js";

async function run(code: string, opts?: { allowJs?: boolean; fileName?: string }) {
  const r = await compile(code, { fileName: opts?.fileName ?? "test.ts", allowJs: opts?.allowJs });
  if (!r.success) throw new Error(`CE: ${r.errors[0]?.message}`);
  const { instance } = await WebAssembly.instantiate(r.binary, r.importObject);
  return { exports: wrapCompiledExports(r, instance) as any };
}

describe("#1074 — export default as Wasm function export", () => {
  it("anonymous export default function emits default export", async () => {
    const { exports } = await run(`
      export default function(x: number): number { return x * 2; }
    `);
    expect(typeof exports.default).toBe("function");
    expect(exports.default(7)).toBe(14);
  });
});
