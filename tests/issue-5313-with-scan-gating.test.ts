// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #5313 — names that only look like a `with` statement, and an object declared twice that `with` uses.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { wrapExports } from "../src/runtime.js";

async function runModule(pre: string, ret: string, target?: "standalone"): Promise<any> {
  const src = `${pre}\nexport function test(): any { return ${ret}; }`;
  const result: any = await compile(src, {
    fileName: "test.ts",
    skipSemanticDiagnostics: true,
    ...(target ? { target } : {}),
  } as any);
  expect(result.binary?.length).toBeGreaterThan(0);
  const importObject: any = result.importObject ?? {};
  const { instance } = await WebAssembly.instantiate(result.binary, importObject);
  importObject.__setExports?.(instance.exports);
  (instance.exports as any).__module_init?.();
  const exp = wrapExports(instance.exports, { signatures: result.exportSignatures });
  return exp.test();
}

describe("#5313 `with` and names that begin like it", () => {
  const REDECLARED_WITH_TARGET = [
    "var obj: any = { a: 1 };",
    "with (obj) { a = 10; }",
    "var obj: any = { b: 2 };",
    "with (obj) { b = 20; }",
  ].join("\n");
  const WITH_FREE_LOOKALIKE = [
    "function withDefaults(o: any): any { return o; }",
    "const withering = { writable: true };",
    "const bandwidth: any = withDefaults(withering);",
  ].join("\n");

  it("still widens a redeclared `with`-target object (standalone)", async () => {
    expect(await runModule(REDECLARED_WITH_TARGET, "obj.b", "standalone")).toBe(20);
  });

  it("still executes an ordinary top-level `with` (standalone)", async () => {
    expect(await runModule("var s: any = { z: 9 };\nwith (s) { z = 44; }", "(s as any).z", "standalone")).toBe(44);
  });

  it("does not confuse a `withDefaults` call for a `with` statement", async () => {
    expect(await runModule(WITH_FREE_LOOKALIKE, "bandwidth.writable ? 1 : 0")).toBe(1);
  });
});
