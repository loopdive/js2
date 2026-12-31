// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";
import { buildIrUnitInventory } from "../src/ir/identity.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { buildIrPlanningIdentityContext } from "../src/ir/planning-identity.js";
import { buildImports } from "../src/runtime.js";
import { ts } from "../src/ts-api.js";

const TARGETS = ["standalone"] as const;

const SOURCE = `
export function run(input: number): number {
  const offset = 2;
  function add(value: number): number { return value + offset; }
  return add(input);
}
`;

async function instantiate(result: CompileResult): Promise<Record<string, Function>> {
  const imports = buildImports(result.imports, undefined, result.stringPool);
  const { instance } = await WebAssembly.instantiate(result.binary, imports);
  const exports = instance.exports as Record<string, Function>;
  imports.setExports?.(exports);
  return exports;
}

describe("#3522 lifted nested-function ownership", () => {
  it("uses the exact inventoried nested source-unit ID instead of a derived synthetic ID", () => {
    const sourceFile = ts.createSourceFile("lifted-source-identity.ts", SOURCE, ts.ScriptTarget.Latest, true);
    const identityContext = buildIrPlanningIdentityContext(
      buildIrUnitInventory([sourceFile], { entrySource: sourceFile }),
    );
    const owner = sourceFile.statements.find(ts.isFunctionDeclaration)!;
    const nested = owner.body!.statements.find(ts.isFunctionDeclaration)!;
    const ownerUnitId = identityContext.unitIdByDeclaration.get(owner)!;
    const nestedUnitId = identityContext.unitIdByDeclaration.get(nested)!;
    const lowered = lowerFunctionAstToIr(owner, { ownerUnitId, identityContext });

    expect(lowered.lifted).toHaveLength(1);
    expect(lowered.lifted[0]!.unitId).toBe(nestedUnitId);
    expect(lowered.liftedUnitProvenance).toEqual([
      expect.objectContaining({
        id: nestedUnitId,
        parentId: ownerUnitId,
        role: "lifted-closure",
        sourceUnit: true,
      }),
    ]);
  });

  it.each(TARGETS)("prepares a nested declaration and its owner atomically in the %s lane", async (target) => {
    const direct = await compile(SOURCE, {
      fileName: `lifted-closure-direct-${target}.ts`,
      emitWat: true,
      optimize: true,
      target,
    });
    const prepared = await compile(SOURCE, {
      fileName: `lifted-closure-prepared-${target}.ts`,
      emitWat: true,
      optimize: true,
      target,
    });

    for (const compiled of [direct, prepared]) {
      expect(compiled.success, compiled.errors.map((error) => error.message).join("\n")).toBe(true);
      expect(WebAssembly.validate(compiled.binary)).toBe(true);
      expect((await instantiate(compiled)).run!(40)).toBe(42);
    }
    expect(prepared.binary.byteLength).toBeLessThanOrEqual(direct.binary.byteLength);
  });

  it("keeps an unsupported nested declaration on direct ownership", async () => {
    const result = await compile(
      `export function run(input: number): number {
        function add(value?: number): number { return value ?? 0; }
        return add(input);
      }`,
      { fileName: "lifted-closure-optional-nested-parameter-fallback.ts" },
    );

    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect((await instantiate(result)).run!(41)).toBe(41);
  });
});
