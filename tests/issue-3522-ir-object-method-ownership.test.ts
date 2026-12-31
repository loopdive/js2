// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";
import { lowerFunctionAstToIr } from "../src/ir/from-ast.js";
import { buildIrUnitInventory } from "../src/ir/identity.js";
import { buildIrPlanningIdentityContext } from "../src/ir/planning-identity.js";
import { buildImports } from "../src/runtime.js";
import { ts } from "../src/ts-api.js";

const TARGETS = ["standalone"] as const;

const SOURCE = `
export function run(input: number): number {
  const valueObject = { valueOf(): number { return input + 1; } };
  const fallbackObject = { toString(): number { return 2; } };
  return +valueObject + +fallbackObject;
}
`;

async function instantiate(result: CompileResult): Promise<Record<string, Function>> {
  const imports = buildImports(result.imports, undefined, result.stringPool);
  const { instance } = await WebAssembly.instantiate(result.binary, imports);
  const exports = instance.exports as Record<string, Function>;
  imports.setExports?.(exports);
  return exports;
}

describe("#3522 object-method ownership", () => {
  it("keeps the lifted method on its exact inventoried object-method unit", () => {
    const sourceFile = ts.createSourceFile("object-method-identity.ts", SOURCE, ts.ScriptTarget.Latest, true);
    const identityContext = buildIrPlanningIdentityContext(
      buildIrUnitInventory([sourceFile], { entrySource: sourceFile }),
    );
    const owner = sourceFile.statements.find(ts.isFunctionDeclaration)!;
    const methods = owner
      .body!.statements.filter(ts.isVariableStatement)
      .flatMap((statement) => [...statement.declarationList.declarations])
      .map((declaration) => declaration.initializer as ts.ObjectLiteralExpression)
      .map((literal) => literal.properties.find(ts.isMethodDeclaration)!);
    const ownerUnitId = identityContext.unitIdByDeclaration.get(owner)!;
    const methodUnitIds = methods.map((method) => identityContext.unitIdByDeclaration.get(method)!);
    const lowered = lowerFunctionAstToIr(owner, { ownerUnitId, identityContext });

    expect(methodUnitIds.map((unitId) => identityContext.unitByUnitId.get(unitId)?.kind)).toEqual([
      "object-method",
      "object-method",
    ]);
    expect(lowered.lifted.map((lifted) => lifted.unitId)).toEqual(methodUnitIds);
    expect(lowered.liftedUnitProvenance).toEqual(
      methodUnitIds.map((methodUnitId) =>
        expect.objectContaining({
          id: methodUnitId,
          parentId: ownerUnitId,
          role: "lifted-closure",
          sourceUnit: true,
        }),
      ),
    );
  });

  it.each(TARGETS)("runs a captured object method and its owner in the %s lane", async (target) => {
    const compiled = await compile(SOURCE, {
      fileName: `object-method-${target}.ts`,
      optimize: true,
      target,
    });
    expect(compiled.success, compiled.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(WebAssembly.validate(compiled.binary)).toBe(true);
    expect((await instantiate(compiled)).run!(40)).toBe(43);
  });

  it("converts an object with a method and data to a number", async () => {
    const result = await compile(
      `export function run(): number {
        const object = { valueOf(): number { return 1; }, data: 2 };
        return +object;
      }`,
      { fileName: "object-method-mixed-direct.ts" },
    );

    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect((await instantiate(result)).run!()).toBe(1);
  });

  it("converts an object whose toString answers a digit", async () => {
    const result = await compile(
      `export function run(): number {
        const object = { toString(): string { return "2"; } };
        return +object;
      }`,
      { fileName: "object-method-string-return-direct.ts" },
    );

    expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
    expect((await instantiate(result)).run!()).toBe(2);
  });
});
