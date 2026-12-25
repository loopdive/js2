// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Shared source analysis of function returns. */
import { ts } from "../../ts-api.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { isClassConstructor } from "../../shared/class-syntax.js";
import { isLetOrConstDeclarationList, isVarDeclarationList } from "../../shared/var-declaration-lists.js";

/** True when some `return <expr>` of `body`, outside nested function-likes and classes, satisfies `predicate`. */
export function someReturnedValue(body: ts.Block, predicate: (value: ts.Expression) => boolean): boolean {
  return !everyReturn(body, (value) => value === undefined || !predicate(value));
}

/** True when every `return` of `body` satisfies `predicate`, which is given `undefined` for one without a value. */
export function everyReturn(body: ts.Block, predicate: (value: ts.Expression | undefined) => boolean): boolean {
  const fails = (node: ts.Node): boolean =>
    ts.isReturnStatement(node)
      ? !predicate(node.expression)
      : !ts.isFunctionLike(node) && !ts.isClassLike(node) && ts.forEachChild(node, fails) === true;
  return !statementsThroughReturn(body.statements).some(fails);
}

/**
 * §15.10.2 HasCallInTailPosition: whether strict code of `fn` returns the result of a call as it is. Generators and
 * async functions have no such call (step 3 to 6), and [[Construct]] still checks a constructor's result.
 */
export function hasTailCall(fn: ts.FunctionLikeDeclaration, strict: boolean | undefined): boolean {
  if (strict !== true || !fn.body || isClassConstructor(fn) || fn.asteriskToken) return false;
  if (fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)) return false;
  return ts.isBlock(fn.body) ? someReturnedValue(fn.body, endsInCall) : endsInCall(fn.body);
}

function endsInCall(value: ts.Expression): boolean {
  const expr = skipOuterExpressions(value);
  if (ts.isConditionalExpression(expr)) return endsInCall(expr.whenTrue) || endsInCall(expr.whenFalse);
  if (ts.isBinaryExpression(expr)) return PASSES_RIGHT.has(expr.operatorToken.kind) && endsInCall(expr.right);
  return ts.isCallExpression(expr) || ts.isTaggedTemplateExpression(expr);
}
const PASSES_RIGHT: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.CommaToken,
]);

/** Whether a `return` gives the result of `call` as it is, the other side of {@link hasTailCall}. */
export function isReturnedCall(call: ts.CallExpression): boolean {
  let value: ts.Expression = call;
  for (let { parent } = value; ; { parent } = value) {
    if (ts.isReturnStatement(parent)) return true;
    const passes =
      ts.isParenthesizedExpression(parent) ||
      (ts.isConditionalExpression(parent) && parent.condition !== value) ||
      (ts.isBinaryExpression(parent) && parent.right === value && PASSES_RIGHT.has(parent.operatorToken.kind));
    if (!passes) return false;
    value = parent as ts.Expression;
  }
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
 * Prepared tails that already use the ordinary statement emitter before their implicit return. A `var` tail only in a
 * regular function; a `let`/`const` tail in any; a resource (`using`) tail in none: its disposal is not lowered.
 * (#8329) A class tail is a statement as a block function's is.
 */
export function isPreparedFallthroughTail(stmt: ts.Statement, unselected: boolean, regular: boolean): boolean {
  return (
    ts.isFunctionDeclaration(stmt) ||
    ts.isClassDeclaration(stmt) ||
    (unselected &&
      (ts.isForInStatement(stmt) ||
        ts.isForOfStatement(stmt) ||
        ts.isLabeledStatement(stmt) ||
        ts.isWithStatement(stmt) ||
        (ts.isVariableStatement(stmt) && isFallthroughTailList(stmt.declarationList, regular))))
  );
}

function isFallthroughTailList(list: ts.VariableDeclarationList, regular: boolean): boolean {
  return isVarDeclarationList(list) ? regular : isLetOrConstDeclarationList(list);
}
