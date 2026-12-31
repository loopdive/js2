// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Shared source analysis of function returns. */
import { ts } from "../ts-api.js";
import { skipOuterExpressions } from "./binding-writes.js";
import { isClassConstructor } from "./class-syntax.js";
import { isResourceDeclarationList } from "./var-declaration-lists.js";

/** True when some `return <expr>` of `body`, outside nested function-likes and classes, satisfies `predicate`. */
export function someReturnedValue(body: ts.Block, predicate: (value: ts.Expression) => boolean): boolean {
  return !everyReturn(body, (value) => value === undefined || !predicate(value));
}

/** True when every `return` of `body` satisfies `predicate`, which is given `undefined` for one without a value. */
export function everyReturn(
  body: ts.Block | ts.SourceFile,
  predicate: (value: ts.Expression | undefined) => boolean,
): boolean {
  const fails = (node: ts.Node): boolean =>
    ts.isReturnStatement(node)
      ? !predicate(node.expression)
      : !ts.isFunctionLike(node) && !ts.isClassLike(node) && ts.forEachChild(node, fails) === true;
  return !statementsThroughReturn(body.statements).some(fails);
}

/** §15.10.2 HasCallInTailPosition: whether strict code of `fn` returns the result of a call as it is. */
export const hasTailCall = (fn: ts.FunctionLikeDeclaration, strict: boolean | undefined): boolean =>
  tailCallsOf(fn, strict).length > 0;

/**
 * The calls whose results strict code of `fn` returns as they are. Generators and async functions have no such call
 * (§15.10.2, step 3 to 6), and [[Construct]] still checks a constructor's result.
 */
export function tailCallsOf(fn: ts.FunctionLikeDeclaration, strict: boolean | undefined): readonly TailCall[] {
  if (strict !== true || !fn.body || isClassConstructor(fn) || fn.asteriskToken) return [];
  if (fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)) return [];
  if (!ts.isBlock(fn.body)) return lastCallsOf(fn.body);
  const found: TailCall[] = [];
  everyReturn(fn.body, (value) => {
    if (value && !hasWorkBehind(value.parent, fn)) found.push(...lastCallsOf(value));
    return true;
  });
  return found;
}

/** Whether a `return` of `fn` stands in a `try` block, in front of a `finally`, or in `for…of`, which closes its iterator. */
function hasWorkBehind(node: ts.Node, fn: ts.Node): boolean {
  const { parent } = node;
  if (parent === fn) return false;
  const isBefore = ts.isTryStatement(parent) && (node === parent.tryBlock || node === parent.catchClause);
  if (isBefore && (parent.finallyBlock || node === parent.tryBlock)) return true;
  return ts.isForOfStatement(parent) || hasWorkBehind(parent, fn);
}

type TailCall = ts.CallExpression | ts.TaggedTemplateExpression;

/** The calls that `value` can end in, whose result is its own. */
function lastCallsOf(value: ts.Expression): readonly TailCall[] {
  const expr = skipOuterExpressions(value);
  if (ts.isConditionalExpression(expr)) return [...lastCallsOf(expr.whenTrue), ...lastCallsOf(expr.whenFalse)];
  if (ts.isBinaryExpression(expr)) return PASSES_RIGHT.has(expr.operatorToken.kind) ? lastCallsOf(expr.right) : [];
  return ts.isCallExpression(expr) || ts.isTaggedTemplateExpression(expr) ? [expr] : [];
}
const PASSES_RIGHT: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.CommaToken,
]);

/** Whether the result of a call of {@link tailCallsOf} is one of the values that `?:`, `&&`, `||` or `??` can give. */
export const isOneOfSeveral = (call: TailCall): boolean =>
  ts.findAncestor(call.parent, (node) => {
    if (ts.isReturnStatement(node) || ts.isFunctionLike(node)) return "quit";
    return (
      ts.isConditionalExpression(node) ||
      (ts.isBinaryExpression(node) && node.operatorToken.kind !== ts.SyntaxKind.CommaToken)
    );
  }) !== undefined;

/** Whether a function returns the value of `expr` as it is, and that can be the result of a call. */
export const returnsCallOf = (expr: ts.Expression): boolean => isReturned(expr) && lastCallsOf(expr).length > 0;

function isReturned(expr: ts.Expression): boolean {
  const { parent } = expr;
  if (ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === expr)) return true;
  if (ts.isConditionalExpression(parent)) return parent.condition !== expr && isReturned(parent);
  const isPassed = ts.isBinaryExpression(parent)
    ? parent.right === expr && PASSES_RIGHT.has(parent.operatorToken.kind)
    : skipOuterExpressions(parent as ts.Expression) === skipOuterExpressions(expr);
  return isPassed && isReturned(parent as ts.Expression);
}

/** Only an unconditional exit of this list. Nested control flow owns its own continuation. */
export const directFunctionExit = (statement: ts.Statement): boolean =>
  ts.isReturnStatement(statement) || ts.isThrowStatement(statement);

/** Keep the full list if skipping the suffix could hide a binding visible before the exit. */
export function statementsThroughReturn(
  statements: readonly ts.Statement[],
  alreadyBound?: (declaration: ts.VariableDeclaration) => boolean,
  exits: (statement: ts.Statement) => boolean = ts.isReturnStatement,
): readonly ts.Statement[] {
  const index = statements.findIndex(exits);
  if (index < 0 || index + 1 === statements.length) return statements;
  for (let i = index + 1; i < statements.length; i++) {
    if (declaresBinding(statements[i]!, alreadyBound)) return statements;
  }
  return statements.slice(0, index + 1);
}

function declaresBinding(node: ts.Node, alreadyBound?: (declaration: ts.VariableDeclaration) => boolean): boolean {
  if (ts.isVariableDeclarationList(node)) return !alreadyBound || !node.declarations.every(alreadyBound);
  if (ts.isDeclarationStatement(node)) return true;
  return (
    !ts.isFunctionLike(node) &&
    !ts.isClassLike(node) &&
    ts.forEachChild(node, (child) => declaresBinding(child, alreadyBound)) === true
  );
}

/**
 * Prepared tails that already use the ordinary statement emitter before their implicit return. A resource
 * (`using`) tail is none: its disposal is not lowered.
 * (#8329) A class tail is a statement as a block function's is.
 */
export function isPreparedFallthroughTail(stmt: ts.Statement, unselected: boolean): boolean {
  return (
    ts.isFunctionDeclaration(stmt) ||
    ts.isClassDeclaration(stmt) ||
    (unselected &&
      (ts.isForInStatement(stmt) ||
        ts.isForOfStatement(stmt) ||
        ts.isLabeledStatement(stmt) ||
        ts.isWithStatement(stmt) ||
        (ts.isVariableStatement(stmt) && !isResourceDeclarationList(stmt.declarationList))))
  );
}
