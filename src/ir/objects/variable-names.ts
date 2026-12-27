// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10074) Names in the source that are no members of an object: `const keys = …` reads no `Array.prototype.keys`, so a
 * program does not hold that method for it.
 */
import { isDeclaredLocalName, isNonReferenceName, storesRightOperand } from "../../shared/binding-writes.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import { isInWithBody } from "../../shared/var-declaration-lists.js";
import { ts } from "../../ts-api.js";
import { resolvesToNonGlobalBinding } from "../analysis/ast-scope.js";

/** Whether `node` gives a function its `name`, a string that a computed key may be: `function at() {}`, `at = () => 1`. */
export function namesFunction(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent)) return parent.name === node;
  if (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent))
    return (
      parent.name === node && parent.initializer !== undefined && isAnonymousFunctionDefinition(parent.initializer)
    );
  return (
    ts.isBinaryExpression(parent) &&
    parent.left === node &&
    storesRightOperand(parent.operatorToken.kind) &&
    isAnonymousFunctionDefinition(parent.right)
  );
}

/**
 * Whether `node` is only the name of a variable that no object holds: one of a script is a property of the global
 * object, and in the body of a `with` the name may be a member of its object.
 */
export function namesVariable(node: ts.Identifier | ts.StringLiteralLike): boolean {
  if (!ts.isIdentifier(node) || namesFunction(node) || isInWithBody(node, true)) return false;
  return (isDeclaredLocalName(node) ? !namesMember(node) : isReference(node)) && resolvesToNonGlobalBinding(node);
}

/** `{ keys }` in a pattern is a key too, and a class has its name as a function does. */
const namesMember = ({ parent }: ts.Identifier): boolean =>
  ts.isClassLike(parent) ||
  (ts.isBindingElement(parent) &&
    !parent.propertyName &&
    !parent.dotDotDotToken &&
    ts.isObjectBindingPattern(parent.parent));

const isReference = (node: ts.Identifier): boolean => {
  const { parent } = node;
  const isKey =
    ts.isShorthandPropertyAssignment(parent) ||
    (ts.isBindingElement(parent) && parent.propertyName === node) ||
    ts.isImportSpecifier(parent) ||
    ts.isExportSpecifier(parent);
  return !isKey && !isNonReferenceName(node);
};
