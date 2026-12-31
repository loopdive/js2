// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import type { RealmNeeds } from "../analysis/object-flow/realm-needs.js";

/**
 * (#9375) Blocks, statement wrappers and module lists do not themselves mention a realm object.
 * Their children still do, including the names in imports and the operand of a return. A source
 * file is significant in its own right (top-level await), as is a declaration list (using).
 */
function onlyChildrenMatter(node: ts.Node): boolean {
  switch (node.kind) {
    case ts.SyntaxKind.Block:
    case ts.SyntaxKind.ReturnStatement:
    case ts.SyntaxKind.ExpressionStatement:
    case ts.SyntaxKind.VariableStatement:
    case ts.SyntaxKind.ParenthesizedExpression:
    case ts.SyntaxKind.ImportDeclaration:
    case ts.SyntaxKind.ImportClause:
    case ts.SyntaxKind.NamedImports:
    case ts.SyntaxKind.ImportSpecifier:
    case ts.SyntaxKind.ExportDeclaration:
    case ts.SyntaxKind.NamedExports:
    case ts.SyntaxKind.ExportSpecifier:
      return true;
    default:
      return false;
  }
}

/** Survey only nodes that can themselves use realm objects. Visit their children in source order. */
export function visitRealmUses(
  sources: readonly ts.SourceFile[],
  needs: RealmNeeds | undefined,
  note: (node: ts.Node) => void,
): void {
  function visit(node: ts.Node): void {
    // The expression owning a numeric literal or an operator already accounts for its use.
    if (
      ts.isNumericLiteral(node) ||
      node.kind === ts.SyntaxKind.ExportKeyword ||
      (node.kind >= ts.SyntaxKind.FirstPunctuation && node.kind <= ts.SyntaxKind.LastPunctuation)
    )
      return;
    if (!onlyChildrenMatter(node)) note(node);
    // (#9999) A dead function can still evaluate its computed name and decorators.
    if (needs && ts.isFunctionLike(node) && needs.neverRuns(node)) {
      const { name, modifiers } = node as ts.MethodDeclaration;
      if (name) visit(name);
      modifiers?.forEach(visit);
    } else ts.forEachChild(node, visit);
  }
  sources.forEach(visit);
}
