// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What of a TypeScript file JavaScript has nothing for. */
import { ts } from "../ts-api.js";

/** A type, or a declaration of one. */
export const isTypeOnly = (node: ts.Node): boolean =>
  ts.isInterfaceDeclaration(node) ||
  ts.isTypeAliasDeclaration(node) ||
  (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node));

/** Whether JavaScript has nothing in the place of `node`, which is no type of another node. */
export function isErased(node: ts.Node): boolean {
  if (ts.isTypeNode(node)) return false;
  if (isTypeOnly(node)) return true;
  if (ts.isHeritageClause(node)) return node.token === ts.SyntaxKind.ImplementsKeyword;
  if (ts.isParameter(node)) return ts.isIdentifier(node.name) && node.name.text === "this";
  // The signature of an overload, an index signature. A method of an object has to have a body.
  if (ts.isFunctionLike(node) && (node as ts.FunctionLikeDeclaration).body === undefined)
    return !ts.isObjectLiteralExpression(node.parent);
  const { modifiers } = node as { modifiers?: ts.NodeArray<ts.ModifierLike> };
  return (
    modifiers?.some(
      ({ kind }) =>
        kind === ts.SyntaxKind.DeclareKeyword || (kind === ts.SyntaxKind.AbstractKeyword && !ts.isClassLike(node)),
    ) === true
  );
}
