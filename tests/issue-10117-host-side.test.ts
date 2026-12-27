// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10117) What JavaScript still does for a compiled module, after the old compiler's part of it left. */
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";
import { buildCompiledAdapterImports, buildCompiledImports, wrapCompiledExports, wrapExports } from "../src/runtime.js";

async function build(source: string, fileName = "main.ts"): Promise<CompileResult> {
  const result = await compile(source, { fileName });
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  return result;
}

const thrownBy = (call: () => unknown): unknown => {
  try {
    call();
  } catch (error) {
    return error;
  }
  throw new Error("nothing was thrown");
};

describe("#10117 the host side of a module", () => {
  it.each(["copy", false] as const)("hands on what a program throws, with marshal %s", async (marshal) => {
    const result = await build(`export function fail(which: number): number {
      if (which === 0) throw 5;
      if (which === 1) throw null;
      if (which === 2) throw "text";
      throw new RangeError("far");
    }`);
    const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
    const { fail } = wrapCompiledExports(result, instance, { marshal });
    expect(thrownBy(() => fail(0))).toBe(5);
    expect(thrownBy(() => fail(1))).toBe(null);
    expect(thrownBy(() => fail(2))).toBe("text");
    expect(thrownBy(() => fail(3))).toEqual(new RangeError("far"));
  });

  it.each([
    ["main.ts", "console.log(Date.now());"],
    ["main.py", "import time\nprint(time.time())\n"],
  ])("asks the embedder for the clock of %s", async (fileName, source) => {
    const result = await build(source, fileName);
    expect(() => buildCompiledImports(result)).toThrow("capability 'clock' requires deps.dateNow");
    expect(buildCompiledImports(result, { dateNow: () => 7 }).env.__date_now!()).toBe(7);
  });

  it("wraps an instance of another realm", async () => {
    const result = await build("export function twice(n: number): number { return 2 * n; }");
    const start = runInContext(
      "(bytes) => new WebAssembly.Instance(new WebAssembly.Module(bytes), {})",
      createContext(),
    );
    expect(wrapExports(start(result.binary)).twice(4)).toBe(8);
  });

  it("reads the manifest of a helper file that an earlier version wrote", async () => {
    const { adapterManifest } = await build("export const now = (): number => Date.now();");
    const imports = adapterManifest!.imports.map((entry) => ({ ...entry, paramCount: 0 }));
    const older = { ...adapterManifest!, imports, stringPool: [], exportBoundaries: {} };
    expect(buildCompiledAdapterImports(older, { dateNow: () => 9 }).env.__date_now!()).toBe(9);
  });
});
