// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";
import { buildImports } from "../src/runtime.js";

async function instantiate(result: CompileResult): Promise<Record<string, Function>> {
  const imports = buildImports(result.imports, undefined, result.stringPool);
  const { instance } = await WebAssembly.instantiate(result.binary, imports);
  const exports = instance.exports as Record<string, Function>;
  imports.setExports?.(exports);
  return exports;
}

describe("#3522 static class-method IR integration", () => {
  it.each(["standalone"] as const)("patches a %s static method through IR without a receiver", async (target) => {
    const result = await compile(
      `
      class MathBox {
        static double(value: number): number { return value * 2; }
      }
      class OffsetBox {
        offset(value: number = 2): number { return value; }
      }
      export function run(value: number): number { return MathBox.double(value) + new OffsetBox().offset(); }
      `,
      { fileName: `ir-static-method-${target}.ts`, target },
    );

    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(WebAssembly.validate(result.binary)).toBe(true);
    expect((await instantiate(result)).run!(20)).toBe(42);
  });

  it("patches same-named static overrides as distinct structural owners", async () => {
    const result = await compile(
      `
      class Animal { static kingdom(): string { return "Animalia"; } }
      class Dog extends Animal { static kingdom(): string { return "Canine"; } }
      export function run(): boolean { return Animal.kingdom() + "/" + Dog.kingdom() === "Animalia/Canine"; }
      `,
      { fileName: "ir-static-method-overrides.ts" },
    );

    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(WebAssembly.validate(result.binary)).toBe(true);
    expect((await instantiate(result)).run!()).toBe(1);
  });
});
