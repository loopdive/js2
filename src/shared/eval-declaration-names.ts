// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The declared names of an eval Script (§19.2.1.3), shared by the legacy fold and the IR's literal eval. */
import { annexBBlockFunctions } from "./annexb-block-functions.js";
import { isDeclaredGlobally } from "./script-global-names.js";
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
export function foldedEvalDeclarationNames(
  sourceFile: ts.SourceFile,
  statements: readonly ts.Statement[] = sourceFile.statements,
): FoldedEvalDeclarationNames {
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
      if (ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.BlockScoped) === 0) {
        addFoldedEvalBindingNames(node.name, varNames);
      }
    }
    ts.forEachChild(node, visit);
  };
  statements.forEach(visit);
  return { varNames, blockFunctionNames };
}

/** (#8045) What GlobalDeclarationInstantiation (§16.1.7) binds on the global object for a Script. */
export interface ScriptGlobalDeclarations {
  /** In creation order. */
  readonly names: readonly string[];
  /** The top-level functions' names: a function also makes the property enumerable where the realm already has one. */
  readonly functions: ReadonlySet<string>;
  /** False where a declaration is not modelled, so `names` can hold more than the Script binds. */
  readonly exact: boolean;
}

const isAmbient = (statement: ts.Statement): boolean =>
  ts.canHaveModifiers(statement) &&
  ts.getModifiers(statement)?.some(({ kind }) => kind === ts.SyntaxKind.DeclareKeyword) === true;

/**
 * The declarations of the Script `sourceFile`: (#8143) the new var bindings of its Annex B block functions (B.3.2.2, in
 * place of step 12), the top-level functions, each placed by its last declaration (functionsToInitialize), then the
 * other VarDeclaredNames in source order. An ambient declaration binds nothing. A block function `annexBBlockFunctions`
 * does not model and a TypeScript namespace or enum, whose emit declares more than its name, make the names inexact.
 */
export function scriptGlobalDeclarations(sourceFile: ts.SourceFile): ScriptGlobalDeclarations {
  const statements = sourceFile.statements.filter((statement) => !isAmbient(statement));
  const { varNames, blockFunctionNames } = foldedEvalDeclarationNames(sourceFile, statements);
  const blockFunctions = annexBBlockFunctions(sourceFile);
  const modelled = new Set(blockFunctions.map(({ declaration }) => declaration.name.text));
  const unmodelled = [
    ...[...blockFunctionNames].filter((name) => !modelled.has(name)),
    ...statements.flatMap((statement) =>
      ts.isModuleDeclaration(statement) || ts.isEnumDeclaration(statement) ? [statement.name.text] : [],
    ),
  ];
  const functions = statements.flatMap((statement) =>
    ts.isFunctionDeclaration(statement) && statement.name && isDeclaredGlobally(sourceFile, statement.name.text)
      ? [statement.name.text]
      : [],
  );
  const annexB = blockFunctions.flatMap(({ declaration, writesVar, varExists }) =>
    writesVar && !varExists ? [declaration.name.text] : [],
  );
  const names = [...new Set([...annexB, ...[...new Set(functions.reverse())].reverse(), ...varNames, ...unmodelled])];
  return {
    names: names.filter((name) => isDeclaredGlobally(sourceFile, name)),
    functions: new Set(functions),
    exact: unmodelled.length === 0,
  };
}
