// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #4027: a function that throws a number compiles, and its other paths run.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const sources: { name: string; source: string }[] = [
  {
    name: "throw of a numeric value",
    source: `export function f(): number { throw 42; }`,
  },
  {
    // The same deferral reached through a conditional, so the function has a
    // normal return path too — this is the shape real code hits.
    name: "numeric throw alongside a normal return",
    source: `export function g(n: number): number {
  if (n < 0) { throw -1; }
  return n;
}`,
  },
];

describe("#4027 — a function that throws a number compiles", () => {
  for (const { name, source } of sources) {
    it(`compiles a function with a ${name}`, async () => {
      const result = await compile(source, { target: "standalone" });

      // The regression: these produced `severity: "error"` and `success: false`.
      const hard = result.errors.filter((e) => e.severity === "error");
      expect(hard.map((e) => e.message)).toEqual([]);
      expect(result.success).toBe(true);
      expect(result.binary.byteLength).toBeGreaterThan(0);
    });
  }

  it("runs the path that does not throw", async () => {
    const result = await compile(
      `export function pick(n: number): number {
  if (n < 0) { throw 7; }
  return n * 2;
}`,
      { target: "standalone" },
    );
    expect(result.success, result.errors.map((e) => e.message).join(" | ")).toBe(true);

    const imports = { ...(result.importObject as Record<string, Record<string, unknown>>) };
    for (const imp of WebAssembly.Module.imports(new WebAssembly.Module(result.binary))) {
      const mod = (imports[imp.module] ??= {});
      if (mod[imp.name] !== undefined) continue;
      if (imp.kind === "function") mod[imp.name] = () => undefined;
      else if (imp.kind === "global") mod[imp.name] = new WebAssembly.Global({ value: "externref" }, undefined);
    }
    const { instance } = await WebAssembly.instantiate(result.binary, imports as WebAssembly.Imports);
    expect((instance.exports as { pick: (n: number) => number }).pick(21)).toBe(42);
  });
});
