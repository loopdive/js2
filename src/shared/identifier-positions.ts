// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Syntactic classifiers of the position an identifier stands in. */
import { ts } from "../ts-api.js";
import { forEachOwnScopeUse } from "./body-references-own-this.js";

/**
 * Whether `node` is an IdentifierName that names a property, where a reserved word may stand: a member access, a member of
 * a class, an object literal or a type, or (`{ await: x }`) the key of a binding pattern's element.
 */
export function isPropertyKeyName(node: ts.Identifier): boolean {
  const { parent } = node;
  if (!parent) return false;
  if (ts.isBindingElement(parent)) return parent.propertyName === node;
  return (
    (ts.isPropertyAccessExpression(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isAccessor(parent) ||
      ts.isEnumMember(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodSignature(parent)) &&
    parent.name === node
  );
}

const isArgumentsReference = (node: ts.Node): boolean =>
  ts.isIdentifier(node) && node.text === "arguments" && !isPropertyKeyName(node);

/**
 * ContainsArguments (§15.7.8) of `node`: a reference to `arguments` outside the functions in it that bind their own.
 * (#8949) A class in it answers for its own initializers, where the reference is an early error already.
 */
export const containsArguments = (node: ts.Node): boolean =>
  forEachOwnScopeUse([node], isArgumentsReference, () => true) === true;
