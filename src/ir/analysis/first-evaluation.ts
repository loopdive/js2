// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7980) Evaluation order at a script's start: whether a reference is evaluated before any code of the script runs.
 * Before the first statement that runs anything only GlobalDeclarationInstantiation (§16.1.7) has run, and it calls
 * no user code, so the realm's own global properties are still the built-ins there, whatever later code may write.
 */
import { ts } from "../../ts-api.js";

/**
 * Whether `reference` is the first evaluation of its script: every statement before its own runs nothing, and on
 * the way up to that statement it is each time the part its parent evaluates first.
 */
export function readsBeforeAnyCode(reference: ts.Expression): boolean {
  let node: ts.Node = reference;
  for (;;) {
    const parent = node.parent;
    if (ts.isSourceFile(parent)) {
      const index = parent.statements.indexOf(node as ts.Statement);
      return parent.statements.slice(0, index).every(runsNothing);
    }
    if (!evaluatesFirst(parent, node)) return false;
    node = parent;
  }
}

/** A call's or `new`'s callee, a member access's object, the first declarator's initializer, or the whole child. */
function evaluatesFirst(parent: ts.Node, child: ts.Node): boolean {
  if (
    ts.isCallExpression(parent) ||
    ts.isNewExpression(parent) ||
    ts.isPropertyAccessExpression(parent) ||
    ts.isElementAccessExpression(parent)
  )
    return parent.expression === child;
  if (ts.isVariableDeclarationList(parent)) return parent.declarations[0] === child;
  if (ts.isVariableDeclaration(parent)) return parent.initializer === child;
  return ts.isParenthesizedExpression(parent) || ts.isExpressionStatement(parent) || ts.isVariableStatement(parent);
}

/**
 * A top-level statement that runs no code: a function declaration, an empty statement, `var`s without initializers,
 * or a string literal statement (a directive such as `"use strict";` among them), whose evaluation reads nothing.
 */
function runsNothing(statement: ts.Statement): boolean {
  if (ts.isFunctionDeclaration(statement) || ts.isEmptyStatement(statement)) return true;
  if (ts.isExpressionStatement(statement)) return ts.isStringLiteral(statement.expression);
  return (
    ts.isVariableStatement(statement) &&
    (statement.declarationList.flags & ts.NodeFlags.BlockScoped) === 0 &&
    statement.declarationList.declarations.every((declaration) => declaration.initializer === undefined)
  );
}
