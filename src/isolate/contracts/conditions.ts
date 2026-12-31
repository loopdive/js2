// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The conditions that a contract states behind `@ensures`, in the comments above a function. */
import type * as TS from "typescript";
import { ts } from "../../ts-api.js";
import { refuseAt } from "../places.js";

const ENSURES = /@ensures\b/gi;

/** The text of each condition as it was written: TypeScript's own reading of a comment changes it. */
export function conditionsOf(node: TS.FunctionDeclaration): string[] {
  const { text } = node.getSourceFile();
  const comments = (ts.getLeadingCommentRanges(text, node.pos) ?? []).map(({ pos, end }) => text.slice(pos, end));
  const tags = comments.filter((comment) => comment.startsWith("/**")).flatMap(tagsIn);
  return tags.filter(({ name }) => name === "ensures").map(({ text }) => checked(text, node));
}

/** A condition that belongs to no function would hold nothing, and nobody would notice. */
export function refuseStray(tree: TS.SourceFile, conditions: number): void {
  const written = tree.text.match(ENSURES)?.length ?? 0;
  if (written !== conditions)
    throw new Error(`${tree.fileName}: each @ensures has to start a line of a /** comment above an exported function`);
}

function tagsIn(comment: string): { name: string; text: string }[] {
  const lines = comment
    .slice("/**".length, -"*/".length)
    .split("\n")
    .map((line) => line.replace(/^\s*\*? ?/, ""));
  const [, ...tags] = `\n${lines.join("\n")}`.split(/\n\s*@(?=\w)/);
  return tags.map((tag) => {
    const [name] = /^\w+/.exec(tag)!;
    return { name, text: tag.slice(name.length).trim() };
  });
}

/** Assignments, and the comma, of which only the last part would count. */
const isNoTest = ({ kind }: TS.BinaryOperatorToken): boolean =>
  kind === ts.SyntaxKind.CommaToken || (kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment);

/** The expression can change something, or is no answer to whether something holds. */
const doesMore = (node: TS.Node): boolean =>
  (ts.isBinaryExpression(node) && isNoTest(node.operatorToken)) ||
  ts.isPostfixUnaryExpression(node) ||
  (ts.isPrefixUnaryExpression(node) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) ||
  ts.isDeleteExpression(node) ||
  ts.isAwaitExpression(node) ||
  ts.forEachChild(node, doesMore) === true;

function checked(condition: string, node: TS.FunctionDeclaration): string {
  const { statements, parseDiagnostics } = ts.createSourceFile(
    "condition.mjs",
    `(${condition}\n); export {};`,
    ts.ScriptTarget.Latest,
  ) as TS.SourceFile & { parseDiagnostics: readonly unknown[] };
  const [first] = statements;
  const isExpression = statements.length === 2 && ts.isExpressionStatement(first!);
  if (!isExpression || parseDiagnostics.length > 0) refuseAt(node, `@ensures needs one expression: ${condition}`);
  if (doesMore(first!)) refuseAt(node, `@ensures can only test, not change anything: ${condition}`);
  return condition;
}
