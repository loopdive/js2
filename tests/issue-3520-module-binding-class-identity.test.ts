// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { buildIrUnitInventory } from "../src/ir/identity.js";
import { makeIrIdentityModuleBindingResolver } from "../src/ir/modules/module-bindings.js";
import { buildIrPlanningIdentityContext, type IrPlanningIdentityContext } from "../src/ir/planning-identity.js";
import { ts } from "../src/ts-api.js";

const MODULE_OPTIONS = {
  numberStorage: "f64",
  allowHostExterns: false,
  allowBuiltinMapExtern: false,
  scriptVarModel: "statement-and-for-heads",
} as const;

interface Fixture {
  readonly checker: ts.TypeChecker;
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly byName: ReadonlyMap<string, ts.SourceFile>;
  readonly context: IrPlanningIdentityContext;
}

function fixture(
  files: Readonly<Record<string, string>>,
  rootOrder = Object.keys(files),
  inventoryOrder = rootOrder,
): Fixture {
  const textByName = new Map(Object.entries(files));
  const options: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    noLib: true,
    strict: false,
    target: ts.ScriptTarget.ES2022,
  };
  const host: ts.CompilerHost = {
    fileExists: (fileName) => textByName.has(fileName),
    readFile: (fileName) => textByName.get(fileName),
    getSourceFile: (fileName, languageVersion) => {
      const text = textByName.get(fileName);
      return text === undefined
        ? undefined
        : ts.createSourceFile(fileName, text, languageVersion, true, ts.ScriptKind.TS);
    },
    getDefaultLibFileName: () => "/repo/lib.d.ts",
    writeFile: () => {},
    getCurrentDirectory: () => "/repo",
    getDirectories: () => [],
    directoryExists: (directoryName) => directoryName === "/repo",
    realpath: (path) => path,
    getCanonicalFileName: (fileName) => fileName,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
  const program = ts.createProgram(rootOrder, options, host);
  const checker = program.getTypeChecker();
  const byName = new Map(rootOrder.map((fileName) => [fileName, program.getSourceFile(fileName)!] as const));
  const sourceFiles = rootOrder.map((fileName) => byName.get(fileName)!);
  const inventoryFiles = inventoryOrder.map((fileName) => byName.get(fileName)!);
  const entrySource = byName.get("/repo/a.ts") ?? inventoryFiles[0]!;
  const inventory = buildIrUnitInventory(inventoryFiles, { checker, entrySource });
  return { checker, sourceFiles, byName, context: buildIrPlanningIdentityContext(inventory) };
}

function collectNodes<T extends ts.Node>(root: ts.Node, guard: (node: ts.Node) => node is T): T[] {
  const nodes: T[] = [];
  const visit = (node: ts.Node): void => {
    if (guard(node)) nodes.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return nodes;
}

function functionDeclaration(sourceFile: ts.SourceFile, name: string): ts.FunctionDeclaration {
  const declaration = sourceFile.statements.find(
    (statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === name,
  );
  if (!declaration) throw new Error(`missing function ${name}`);
  return declaration;
}

function identifierUse(root: ts.Node, name: string): ts.Identifier {
  const identifier = collectNodes(
    root,
    (node): node is ts.Identifier =>
      ts.isIdentifier(node) &&
      node.text === name &&
      !(ts.isVariableDeclaration(node.parent) && node.parent.name === node),
  )[0];
  if (!identifier) throw new Error(`missing identifier use ${name}`);
  return identifier;
}

describe("#3520 module-binding and local-class identity", () => {
  it("keeps same-labelled module storage distinct across sources and inventory order", () => {
    const files = {
      "/repo/a.ts": `let shared: number = 1; export function read(): number { return shared; }`,
      "/repo/b.ts": `let shared: number = 2; export function readB(): number { return shared; }`,
    } as const;
    const forward = fixture(files, ["/repo/a.ts", "/repo/b.ts"]);
    const reversed = fixture(files, ["/repo/b.ts", "/repo/a.ts"], ["/repo/b.ts", "/repo/a.ts"]);

    const bindingIds = (graph: Fixture): readonly [string, string] => {
      const a = graph.byName.get("/repo/a.ts")!;
      const b = graph.byName.get("/repo/b.ts")!;
      const resolver = makeIrIdentityModuleBindingResolver(graph.checker, MODULE_OPTIONS, graph.context);
      const aBinding = resolver(identifierUse(functionDeclaration(a, "read"), "shared"))!;
      const bBinding = resolver(identifierUse(functionDeclaration(b, "readB"), "shared"))!;
      expect(aBinding.declarationOrdinal).toBe(0);
      expect(bBinding.declarationOrdinal).toBe(0);
      expect(aBinding.globalBindingId).not.toBe(bBinding.globalBindingId);
      expect(aBinding.tdzBindingId).not.toBe(bBinding.tdzBindingId);
      return [aBinding.globalBindingId, bBinding.globalBindingId];
    };

    expect(bindingIds(reversed)).toEqual(bindingIds(forward));
  });
});
