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

/**
 * A candidate for a binding by name, including declarations, shorthand values and computed keys.
 * Resolving a non-computed property name instead can force inference of its entire receiver.
 */
export const isNonPropertyIdentifier = (node: ts.Node): node is ts.Identifier =>
  ts.isIdentifier(node) && !isPropertyKeyName(node);

/** Whether `root` or any node under it, nested functions and classes included, is one `test` accepts. */
export function anyNode(root: ts.Node, test: (node: ts.Node) => boolean): boolean {
  const visit = (child: ts.Node): boolean => test(child) || (ts.forEachChild(child, visit) ?? false);
  return visit(root);
}

/** Whether `node` is a label (`x:`, `break x`). */
export const isLabelName = ({ parent }: ts.Identifier): boolean =>
  parent !== undefined && (ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent));

const isArgumentsReference = (node: ts.Node): boolean =>
  isNonPropertyIdentifier(node) && node.text === "arguments" && !isLabelName(node);

/**
 * ContainsArguments (§15.7.8) of `node`: a reference to `arguments` outside the functions in it that bind their own.
 * (#8949) A class in it is not entered but for its keys and heritage: the early errors of a source report its fields
 * and static blocks by themselves, those of an eval text do not yet.
 */
export const containsArguments = (node: ts.Node): boolean =>
  forEachOwnScopeUse([node], isArgumentsReference, () => true) === true;

/** Whether `node` is `ancestor` or stands in it. */
export function isDescendantOf(node: ts.Node, ancestor: ts.Node): boolean {
  return ts.findAncestor(node, (current) => current === ancestor) !== undefined;
}
