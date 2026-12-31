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
  const offset = 2;
  const add = (value: number): number => value + offset;
  const twice = function (value: number): number { return value * 2; };
  return twice(add(input));
}
`;

const MUTABLE_SOURCE = `
export function run(input: number): number {
  let total = input;
  const add = (value: number): number => {
    total += value;
    return total;
  };
  const read = function (): number { return total; };
  return add(2) + read();
}
`;

const NESTED_SOURCE = `
export function run(input: number): number {
  const outer = (offset: number): number => {
    const inner = (value: number): number => value + offset;
    return inner(input);
  };
  return outer(2);
}
`;

async function instantiate(result: CompileResult): Promise<Record<string, Function>> {
  const imports = buildImports(result.imports, undefined, result.stringPool);
  const { instance } = await WebAssembly.instantiate(result.binary, imports);
  const exports = instance.exports as Record<string, Function>;
  imports.setExports?.(exports);
  return exports;
}

describe("#3522 closure-literal ownership", () => {
  it("keeps arrow and function-expression artifacts on their exact inventoried source IDs", () => {
    const sourceFile = ts.createSourceFile("closure-literal-source-identity.ts", SOURCE, ts.ScriptTarget.Latest, true);
    const identityContext = buildIrPlanningIdentityContext(
      buildIrUnitInventory([sourceFile], { entrySource: sourceFile }),
    );
    const owner = sourceFile.statements.find(ts.isFunctionDeclaration)!;
    const declarations = owner
      .body!.statements.filter(ts.isVariableStatement)
      .flatMap((statement) => statement.declarationList.declarations.map((declaration) => declaration.initializer));
    const arrow = declarations.find((declaration): declaration is import("typescript").ArrowFunction =>
      ts.isArrowFunction(declaration),
    )!;
    const functionExpression = declarations.find(
      (declaration): declaration is import("typescript").FunctionExpression => ts.isFunctionExpression(declaration),
    )!;
    const lowered = lowerFunctionAstToIr(owner, {
      ownerUnitId: identityContext.unitIdByDeclaration.get(owner)!,
      identityContext,
    });

    expect(lowered.lifted.map((candidate) => candidate.unitId)).toEqual([
      identityContext.unitIdByDeclaration.get(arrow),
      identityContext.unitIdByDeclaration.get(functionExpression),
    ]);
    expect(lowered.liftedUnitProvenance).toEqual([
      expect.objectContaining({ sourceUnit: true, role: "lifted-closure" }),
      expect.objectContaining({ sourceUnit: true, role: "lifted-closure" }),
    ]);
  });

  it("keeps a nested closure tree on exact source IDs under one terminal owner", () => {
    const sourceFile = ts.createSourceFile(
      "nested-closure-source-identity.ts",
      NESTED_SOURCE,
      ts.ScriptTarget.Latest,
      true,
    );
    const identityContext = buildIrPlanningIdentityContext(
      buildIrUnitInventory([sourceFile], { entrySource: sourceFile }),
    );
    const owner = sourceFile.statements.find(ts.isFunctionDeclaration)!;
    const arrows: import("typescript").ArrowFunction[] = [];
    const visit = (node: import("typescript").Node): void => {
      if (ts.isArrowFunction(node)) arrows.push(node);
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(owner.body!, visit);
    const lowered = lowerFunctionAstToIr(owner, {
      ownerUnitId: identityContext.unitIdByDeclaration.get(owner)!,
      identityContext,
    });

    expect(arrows).toHaveLength(2);
    expect(new Set(lowered.lifted.map((candidate) => candidate.unitId))).toEqual(
      new Set(arrows.map((arrow) => identityContext.unitIdByDeclaration.get(arrow))),
    );
    expect(lowered.liftedUnitProvenance).toEqual([
      expect.objectContaining({ sourceUnit: true, role: "lifted-closure" }),
      expect.objectContaining({ sourceUnit: true, role: "lifted-closure" }),
    ]);
  });

  it.each(TARGETS)("runs closure literals and their owner in the %s lane", async (target) => {
    const compiled = await compile(SOURCE, {
      fileName: `closure-literal-${target}.ts`,
      optimize: true,
      target,
    });
    expect(compiled.success, compiled.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(WebAssembly.validate(compiled.binary)).toBe(true);
    expect((await instantiate(compiled)).run!(40)).toBe(84);
  });

  it.each(TARGETS)("shares one mutable capture across sibling closures in the %s lane", async (target) => {
    const compiled = await compile(MUTABLE_SOURCE, {
      fileName: `closure-literal-mutable-${target}.ts`,
      optimize: true,
      target,
    });
    expect(compiled.success, compiled.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(WebAssembly.validate(compiled.binary)).toBe(true);
    expect((await instantiate(compiled)).run!(5)).toBe(14);
  });

  it.each(TARGETS)("runs nested closure trees in the %s lane", async (target) => {
    const compiled = await compile(NESTED_SOURCE, {
      fileName: `nested-closure-${target}.ts`,
      optimize: true,
      target,
    });
    expect(compiled.success, compiled.errors.map((error) => error.message).join("\n")).toBe(true);
    expect(WebAssembly.validate(compiled.binary)).toBe(true);
    expect((await instantiate(compiled)).run!(40)).toBe(42);
  });
});
