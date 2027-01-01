// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10811) `var args = arguments;`: a variable that is another name of its function's arguments object. Where the code
 * only reads the length and elements that are there, the entry frame (`functions/arguments-object.ts`) serves it as it
 * serves the name `arguments`, and nobody needs the object.
 */
import {
  isDeleteOperand,
  isNonReferenceName,
  isStoreTarget,
  outermostParenthesized,
} from "../../shared/binding-writes.js";
import { hasOtherBindingOrWrite, loopCounterOf } from "../../shared/numeric-loop-index.js";
import { outermostTransparent } from "../../shared/transparent-expressions.js";
import { isResourceDeclarationList } from "../../shared/var-declaration-lists.js";
import { isFunctionScopeBoundary } from "../../shared/var-scopes.js";
import { forEachChild, ts } from "../../ts-api.js";

/**
 * The name that the top of the body of `fn` gives its arguments object, where the code only reads supplied positions
 * through it. A function with parameters keeps the object: sloppy code shares them with it, also where another binding
 * hides them.
 */
export function argumentsAliasOf(fn: ts.FunctionLikeDeclaration): ts.Identifier | undefined {
  if (!fn.body || !ts.isBlock(fn.body) || fn.parameters.length) return undefined;
  for (const statement of fn.body.statements) {
    // `using` asks the object for a method.
    if (!ts.isVariableStatement(statement) || isResourceDeclarationList(statement.declarationList)) continue;
    for (const { name, initializer } of statement.declarationList.declarations)
      if (ts.isIdentifier(name) && initializer && ts.isIdentifier(initializer) && initializer.text === "arguments")
        return hasOtherBindingOrWrite(fn, name) || !onlyReadsPositions(fn, name, initializer) ? undefined : name;
  }
  return undefined;
}

/**
 * Whether `fn` itself reads the length or a supplied element at every mention of `alias`, once that has its value, and
 * names the object nowhere but in `origin`.
 */
function onlyReadsPositions(fn: ts.FunctionLikeDeclaration, alias: ts.Identifier, origin: ts.Identifier): boolean {
  const visit = (node: ts.Node): true | undefined => {
    if (ts.isIdentifier(node)) {
      if (node === alias || node === origin || isNonReferenceName(node)) return undefined;
      if (node.text !== alias.text) return node.text === "arguments" || undefined;
      return node.pos < alias.end || !readsPosition(node) || undefined;
    }
    // Code of a class or a nested function has other arguments, and may run at any time.
    if (node !== fn && opensOtherCode(node)) return mentions(node, alias.text) || undefined;
    return forEachChild(node, visit);
  };
  return !visit(fn);
}

const opensOtherCode = (node: ts.Node): boolean => isFunctionScopeBoundary(node) || ts.isClassLike(node);

function mentions(node: ts.Node, name: string): boolean {
  return ts.isIdentifier(node)
    ? node.text === name && !isNonReferenceName(node)
    : !!forEachChild(node, (child) => mentions(child, name) || undefined);
}

function readsPosition(alias: ts.Identifier): boolean {
  const access = alias.parent;
  if (!plainArgumentRead(access) || isStoreTarget(access) || isDeleteOperand(access)) return false;
  if (ts.isPropertyAccessExpression(access)) return isLengthOf(access, alias.text);
  return access.expression === alias && readsSupplied(access);
}

/**
 * Whether the element that `access` reads is there: its key counts from a position up to the length of what it reads, or
 * from the end down to 0, and it is read in a turn of that loop.
 */
export function readsSupplied({ expression: list, argumentExpression: index }: ts.ElementAccessExpression): boolean {
  if (!ts.isIdentifier(list) || !ts.isIdentifier(index)) return false;
  const counter = loopCounterOf(index);
  const test = counter?.loop.condition;
  if (!counter || !test || !ts.isBinaryExpression(test) || !ts.isIdentifier(test.left) || test.left.text !== index.text)
    return false;
  const { loop, start, step } = counter;
  // Nested code may run after the loop, and the step and the test run behind the last turn.
  if (ts.findAncestor(index, (around) => around === loop.statement || opensOtherCode(around)) !== loop.statement)
    return false;
  if (step === 1)
    return (
      isInteger(start) && test.operatorToken.kind === ts.SyntaxKind.LessThanToken && isLengthOf(test.right, list.text)
    );
  return (
    ts.isBinaryExpression(start) &&
    start.operatorToken.kind === ts.SyntaxKind.MinusToken &&
    isLengthOf(start.left, list.text) &&
    isInteger(start.right) &&
    Number(start.right.text) >= 1 &&
    test.operatorToken.kind === ts.SyntaxKind.GreaterThanEqualsToken &&
    isInteger(test.right)
  );
}

const isInteger = (value: ts.Expression): value is ts.NumericLiteral =>
  ts.isNumericLiteral(value) && Number.isInteger(Number(value.text));

const isLengthOf = (value: ts.Node, name: string): boolean =>
  ts.isPropertyAccessExpression(value) &&
  value.name.text === "length" &&
  ts.isIdentifier(value.expression) &&
  value.expression.text === name;

/** Whether `target` is called, so that the function it names receives the object it is read from. */
export function usesArgumentsReceiver(target: ts.Expression): boolean {
  const parent = target.parent;
  return (
    (ts.isCallExpression(parent) && parent.expression === target) ||
    (ts.isTaggedTemplateExpression(parent) && parent.tag === target)
  );
}

/** Optional chains need the base object. Type wrappers can conceal a call or assignment. */
export function plainArgumentRead(access: ts.Node): access is ts.ElementAccessExpression | ts.PropertyAccessExpression {
  if (!(ts.isElementAccessExpression(access) || ts.isPropertyAccessExpression(access)) || access.questionDotToken)
    return false;
  const target = outermostParenthesized(access);
  return outermostTransparent(target) === target && !usesArgumentsReceiver(target);
}
