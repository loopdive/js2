// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Shared source analysis of function returns. */
import { ts } from "../../ts-api.js";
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
