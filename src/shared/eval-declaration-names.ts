// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The declared names of an eval Script (§19.2.1.3), shared by the legacy fold and the IR's literal eval. */
import { annexBBlockFunctions } from "./annexb-block-functions.js";
import { ts } from "../ts-api.js";

export function addFoldedEvalBindingNames(name: ts.BindingName, names: Set<string>): void {
  if (ts.isIdentifier(name)) {
    names.add(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isOmittedExpression(element)) continue;
    addFoldedEvalBindingNames(element.name, names);
  }
}

export interface FoldedEvalDeclarationNames {
  varNames: ReadonlySet<string>;
  blockFunctionNames: ReadonlySet<string>;
}

/** Collect ordinary VarDeclaredNames separately from sloppy Annex-B block
 * functions. The former collide with intervening lexical records; the latter
 * use B.3.3's cancellation rule and must fall back instead of throwing. */
export function foldedEvalDeclarationNames(sourceFile: ts.SourceFile): FoldedEvalDeclarationNames {
  const varNames = new Set<string>();
  const blockFunctionNames = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node)) {
      if (node.name) {
        (ts.isSourceFile(node.parent) ? varNames : blockFunctionNames).add(node.name.text);
      }
      return;
    }
    if (
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isClassExpression(node)
    ) {
      return;
    }
    if (ts.isVariableDeclaration(node)) {
      const list = node.parent;
      if (ts.isVariableDeclarationList(list) && (list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) === 0) {
        addFoldedEvalBindingNames(node.name, varNames);
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sourceFile, visit);
  return { varNames, blockFunctionNames };
}

/**
 * (#8045) The keys GlobalDeclarationInstantiation (§16.1.7) creates on the global object for the Script
 * `sourceFile`, in creation order: (#8143) the new var bindings of its Annex B block functions (B.3.2.2, in place of
 * step 12), the top-level functions' names, each placed by its last declaration (functionsToInitialize), then the other
 * VarDeclaredNames in source order. Undefined where a block function is not one `annexBBlockFunctions` models, or
 * where a TypeScript ambient, namespace or enum declaration's emit differs from its names.
 */
export function scriptGlobalDeclarationKeys(sourceFile: ts.SourceFile): readonly string[] | undefined {
  const { varNames, blockFunctionNames } = foldedEvalDeclarationNames(sourceFile);
  const typeScriptOnly = (statement: ts.Statement) =>
    ts.isModuleDeclaration(statement) ||
    ts.isEnumDeclaration(statement) ||
    (ts.canHaveModifiers(statement) &&
      ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword));
  const blockFunctions = annexBBlockFunctions(sourceFile);
  const modelled = new Set(blockFunctions.map(({ declaration }) => declaration.name.text));
  if ([...blockFunctionNames].some((name) => !modelled.has(name)) || sourceFile.statements.some(typeScriptOnly))
    return undefined;
  const functions = sourceFile.statements.flatMap((statement) =>
    ts.isFunctionDeclaration(statement) && statement.name ? [statement.name.text] : [],
  );
  const annexB = blockFunctions.flatMap(({ declaration, writesVar, varExists }) =>
    writesVar && !varExists ? [declaration.name.text] : [],
  );
  return [...new Set([...annexB, ...[...new Set(functions.reverse())].reverse(), ...varNames])];
}
