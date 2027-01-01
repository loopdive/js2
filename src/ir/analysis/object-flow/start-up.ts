// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9083) The shape of start-up code: the statements that run one after the other, and what they do for certain.
//
// (#9658) They are those at the top of a file, and those in the body of `(function () { … })();` or in a block among them,
// also of an arrow function (#10771).
import type ts from "typescript";
import { outermostParenthesized, skipOuterExpressions } from "../../../shared/binding-writes.js";
import { forEachOwnScopeUse } from "../../../shared/body-references-own-this.js";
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

/** The call of `fn` where it is written, as in `(function () { … })()`. */
export function callInPlace(fn: ts.Expression): ts.CallExpression | undefined {
  const callee = outermostParenthesized(fn);
  return api.isCallExpression(callee.parent) && callee.parent.expression === callee ? callee.parent : undefined;
}

type CalledInPlace = (ts.FunctionExpression | ts.ArrowFunction) & { readonly body: ts.Block };

/** Whether that call runs the statements of `node` at once, and nothing else can call the function. */
export function isOnlyCalledInPlace(node: ts.Node): node is CalledInPlace {
  if (!(api.isFunctionExpression(node) || api.isArrowFunction(node)) || !api.isBlock(node.body)) return false;
  const isPlain = !node.name && !node.asteriskToken && !node.modifiers?.length;
  return isPlain && callInPlace(node) !== undefined && !(api.isFunctionExpression(node) && usesArguments(node));
}

const usingArguments = new WeakMap<ts.Node, boolean>();

/** Whether the function uses its `arguments`, whose `callee` it is, so that any code can call it with them. */
function usesArguments(fn: ts.FunctionExpression): boolean {
  const isArguments = (node: ts.Node): boolean => api.isIdentifier(node) && node.text === "arguments";
  if (!usingArguments.has(fn))
    usingArguments.set(fn, forEachOwnScopeUse([...fn.parameters, fn.body], isArguments, () => true) === true);
  return usingArguments.get(fn)!;
}

/** The body of the function that `statement` does nothing but call, where only that call runs it, and to its end. */
export function bodyRunBy(statement: ts.Node): ts.Block | undefined {
  const call = api.isExpressionStatement(statement) && skipOuterExpressions(statement.expression);
  const fn = call && api.isCallExpression(call) ? skipOuterExpressions(call.expression) : undefined;
  return fn && isOnlyCalledInPlace(fn) && !canReturn(fn.body) ? fn.body : undefined;
}

/** What the start-up code does with some code: runs it once for certain, perhaps or more than once, or has none of it. */
export type StartUpRun = "certain" | "uncertain" | "elsewhere";

const inOrder = new WeakMap<ts.Block, boolean>();

/** Whether the statements of `node` are start-up code, which runs once and in their order. */
export function runsInOrder(node: ts.Node): node is ts.SourceFile | ts.Block {
  if (!api.isBlock(node)) return api.isSourceFile(node);
  if (!inOrder.has(node)) {
    inOrder.set(node, isOnlyCalledInPlace(node.parent) ? isBodyInOrder(node) : runsInOrder(node.parent));
  }
  return inOrder.get(node)!;
}

function isBodyInOrder(body: ts.Block): boolean {
  const statement = api.findAncestor(body.parent, api.isStatement)!;
  return runsInOrder(statement.parent) && bodyRunBy(statement) === body;
}

/** All start-up statements among `statements`, in their order. */
export const startUpStatements = (statements: readonly ts.Statement[]): readonly ts.Statement[] =>
  statements.flatMap((statement) => {
    const inner = api.isBlock(statement) ? statement : bodyRunBy(statement);
    return [statement, ...startUpStatements(inner?.statements ?? [])];
  });

/** The start-up statement that `node` runs with, unless a function or a class runs it. */
export function statementAtTop(node: ts.Node): ts.Node | undefined {
  for (let at = node; ; at = at.parent) {
    if (runsApart(at)) return undefined;
    if (runsInOrder(at.parent)) return at;
  }
}

/** The statement that evaluates `expression` for certain and once, and then does nothing but store the value. */
export function statementOf(expression: ts.Node): ts.Statement | undefined {
  let at = expression.parent;
  while (api.isParenthesizedExpression(at) || isAssignment(at)) at = at.parent;
  if (api.isVariableDeclaration(at)) at = at.parent.parent;
  return api.isExpressionStatement(at) || api.isVariableStatement(at) || api.isReturnStatement(at) ? at : undefined;
}

/** Whether a start-up statement evaluates `expression` for certain and once, as all that it does. */
export function isDoneAtTop(expression: ts.Node): boolean {
  const statement = statementOf(expression);
  return statement !== undefined && runsInOrder(statement.parent);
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
