// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whether a program reads what it catches: the one way a realm error becomes a program value. */
import { ts } from "../../ts-api.js";

/**
 * `node` holds a `catch` clause whose binding reads the payload: a destructuring pattern, or the bound name anywhere
 * in the clause's block but as the operand of a rethrow (`throw e;` passes the payload on unread).
 */
export function readsCatchPayload(node: ts.Node): boolean {
  if (ts.isCatchClause(node) && node.variableDeclaration && readsBinding(node.variableDeclaration.name, node.block))
    return true;
  return ts.forEachChild(node, readsCatchPayload) === true;
}

function readsBinding(name: ts.BindingName, block: ts.Block): boolean {
  if (!ts.isIdentifier(name)) return true;
  const named = (node: ts.Node): boolean => ts.isIdentifier(node) && node.text === name.text;
  const reads = (node: ts.Node): boolean =>
    !(ts.isThrowStatement(node) && named(node.expression)) && (named(node) || ts.forEachChild(node, reads) === true);
  return reads(block);
}
