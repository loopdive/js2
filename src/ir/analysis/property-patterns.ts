// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { stripParens } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";

/** Where a pattern accepts parentheses: nowhere, around the whole read `(o.x)`, or around its owner `(o).x` too. */
type Parentheses = "none" | "read" | "owner";

/** A plain `owner.key` read: neither an optional chain link nor a private name. */
export function propertyRead(
  raw: ts.Expression | undefined,
  parentheses: Parentheses = "owner",
): { owner: ts.Expression; key: string } | undefined {
  const node = raw && (parentheses === "none" ? raw : stripParens(raw));
  if (!node || !ts.isPropertyAccessExpression(node) || node.questionDotToken || !ts.isIdentifier(node.name)) return;
  return { owner: parentheses === "owner" ? stripParens(node.expression) : node.expression, key: node.name.text };
}

/** The key of a plain `this.key` read. */
export function thisRead(raw: ts.Expression | undefined, parentheses?: Parentheses): string | undefined {
  const read = propertyRead(raw, parentheses);
  return read?.owner.kind === ts.SyntaxKind.ThisKeyword ? read.key : undefined;
}

/** A binary expression with exactly this operator. Parentheses around it are ignored, those of its operands kept. */
export function binary(raw: ts.Expression | undefined, operator: ts.SyntaxKind): ts.BinaryExpression | undefined {
  const node = raw && stripParens(raw);
  return node && ts.isBinaryExpression(node) && node.operatorToken.kind === operator ? node : undefined;
}

/** Match the same statement with or without a surrounding pair of braces. */
export function singleStatement(statement: ts.Statement): ts.Statement | undefined {
  return ts.isBlock(statement) ? (statement.statements.length === 1 ? statement.statements[0] : undefined) : statement;
}
