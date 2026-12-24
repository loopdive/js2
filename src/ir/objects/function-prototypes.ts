// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9007) Where a program may make an object whose prototype is a function: it needs the proxy carrier, which links one
 * (`prototype-chain-links.ts`). A use that this misses aborts by name.
 */
import { assignedValue, isAssignmentOperator, skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { literalFieldName } from "./literal-field-name.js";

/** The value `node` gives an object as its prototype: `Object.create(value)`, or `F.prototype = value` for its instances. */
function prototypeGiven(node: ts.Node, isObjectCreate: boolean): ts.Expression | undefined {
  if (isObjectCreate) return (node as ts.CallExpression).arguments[0];
  if (!ts.isBinaryExpression(node) || !isAssignmentOperator(node.operatorToken.kind)) return undefined;
  const target = skipOuterExpressions(node.left);
  const isMember = ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target);
  return isMember && literalFieldName(target) === "prototype" ? assignedValue(node) : undefined;
}

/** A function, or a call or `new` of `Function`, `Function.prototype`, or the prototype of another value. */
function spellsFunction(expression: ts.Expression): boolean {
  const value = skipOuterExpressions(expression);
  if (ts.isFunctionExpression(value) || ts.isArrowFunction(value) || ts.isClassExpression(value)) return true;
  if (ts.isCallExpression(value) || ts.isNewExpression(value)) {
    const callee = skipOuterExpressions(value.expression);
    if (ts.isPropertyAccessExpression(callee)) return callee.name.text === "getPrototypeOf";
    return ts.isIdentifier(callee) && callee.text === "Function";
  }
  return ts.isPropertyAccessExpression(value) && value.getText() === "Function.prototype";
}

/** Whether some variable or declaration named `name` in the file holds a function. */
function namesFunction(file: ts.SourceFile, name: string): boolean {
  const names = (node: ts.Node): boolean =>
    ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name?.text === name) ||
    (ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      !!node.initializer &&
      spellsFunction(node.initializer)) ||
    ts.forEachChild(node, names) === true;
  return names(file);
}

export function givesFunctionAsPrototype(node: ts.Node, isObjectCreate: boolean): boolean {
  const given = prototypeGiven(node, isObjectCreate);
  if (!given) return false;
  const value = skipOuterExpressions(given);
  return spellsFunction(value) || (ts.isIdentifier(value) && namesFunction(value.getSourceFile(), value.text));
}
