// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9083) The shape of start-up code: the statements that run one after the other, and what they do for certain.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import type { FunctionNode } from "./source-index.js";

/** Code that runs at another time than what is around it: a function, or the fields and static blocks of a class. */
export const runsApart = (node: ts.Node): boolean =>
  api.isFunctionLike(node) || api.isPropertyDeclaration(node) || api.isClassStaticBlockDeclaration(node);

/** The innermost such code that `node` is a part of. The computed key of a method or a field runs with what is around it. */
export function codeAround(node: ts.Node): ts.Node | undefined {
  let at = node;
  while (at.parent) {
    const { parent } = at;
    if (!api.isComputedPropertyName(at) && runsApart(parent)) return parent;
    at = parent;
  }
  return undefined;
}

/** The statement at the top of the file that `node` runs with, unless a function or a class runs it. */
export function statementAtTop(node: ts.Node): ts.Node | undefined {
  for (let at = node; ; at = at.parent) {
    if (runsApart(at)) return undefined;
    if (api.isSourceFile(at.parent)) return at;
  }
}

/** The statement that evaluates `expression` for certain and once, and then does nothing but store the value. */
export function statementOf(expression: ts.Node): ts.Statement | undefined {
  let at = expression.parent;
  while (api.isParenthesizedExpression(at) || isAssignment(at)) at = at.parent;
  if (api.isVariableDeclaration(at)) at = at.parent.parent;
  return api.isExpressionStatement(at) || api.isVariableStatement(at) || api.isReturnStatement(at) ? at : undefined;
}

export const isAssignment = (node: ts.Node): node is ts.BinaryExpression =>
  api.isBinaryExpression(node) && node.operatorToken.kind === api.SyntaxKind.EqualsToken;

/** Whether each call of `fn` that does not throw runs `statement`, one of those it consists of. */
export function isAlwaysRunBy({ body }: FunctionNode, statement: ts.Statement): boolean {
  if (!body || statement.parent !== body) return false;
  const { statements } = body as ts.Block;
  return !statements.slice(0, statements.indexOf(statement)).some(canReturn);
}

/** Whether `node` has a `return` of the function it is in. */
export const canReturn = (node: ts.Node): boolean =>
  api.isReturnStatement(node) || (!runsApart(node) && api.forEachChild(node, canReturn) === true);

/** Place `index` of `count`. */
export interface Turn {
  readonly index: number;
  readonly count: number;
}

/** Where `call` comes among the calls of `statement`, not counting those that a function in it makes. */
export function turnOf(call: ts.Node, statement: ts.Node): Turn {
  const calls: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (!api.isFunctionLike(node)) api.forEachChild(node, visit);
    // What it is called with was evaluated before.
    if (api.isCallExpression(node) || api.isNewExpression(node)) calls.push(node);
  };
  visit(statement);
  return { index: calls.indexOf(call), count: calls.length };
}

/** `B.prototype = new A()`, also where a function gets the object first, as in `B.prototype = extend(new A(), …)`. */
export function isStoredAsPrototype(made: ts.Expression): boolean {
  let at: ts.Node = made;
  while (api.isParenthesizedExpression(at.parent) || (api.isCallExpression(at.parent) && at.parent.expression !== at))
    at = at.parent;
  const { parent } = at;
  return isAssignment(parent) && api.isPropertyAccessExpression(parent.left) && parent.left.name.text === "prototype";
}
