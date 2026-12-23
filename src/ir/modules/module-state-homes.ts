// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8844) What a module-init keeps for its module besides the bindings the text declares: the state of its evaluation
 * (`module-evaluation.ts`) and its `import.meta` object (`import-meta.ts`). Each has a home like a declaration read as a
 * value has, declared by a node of the module: the token it ends with, and its first `import.meta`.
 */
import { forEachChild, ts } from "../../ts-api.js";
import type { DynamicImports } from "./dynamic-imports.js";

type EndOfFileToken = ts.SourceFile["endOfFileToken"];
export type ModuleStateDeclaration = EndOfFileToken | ts.MetaProperty;

export const isEvaluationHome = (node: ts.Node): node is EndOfFileToken => node.kind === ts.SyntaxKind.EndOfFileToken;

export const isImportMeta = (node: ts.Node): node is ts.MetaProperty =>
  ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword;

export const isModuleStateDeclaration = (node: ts.Node): node is ModuleStateDeclaration =>
  isEvaluationHome(node) || isImportMeta(node);

export const moduleStateName = (declaration: ModuleStateDeclaration): string =>
  isEvaluationHome(declaration) ? "*evaluation*" : "*import.meta*";

/** The declaration of `module`'s `import.meta` object: the first in its text, or none. */
export function importMetaDeclaration(module: ts.SourceFile): ts.MetaProperty | undefined {
  if (!module.text.includes("import")) return undefined;
  const find = (node: ts.Node): ts.MetaProperty | undefined => (isImportMeta(node) ? node : forEachChild(node, find));
  return find(module);
}

/** What declares `module`'s state: its evaluation's where some `import()` can reach the module. */
export function moduleStateDeclarations(
  module: ts.SourceFile,
  { evaluated }: DynamicImports,
): readonly ModuleStateDeclaration[] {
  const declarations = [evaluated.has(module) ? module.endOfFileToken : undefined, importMetaDeclaration(module)];
  return declarations.filter((declaration) => declaration !== undefined);
}
