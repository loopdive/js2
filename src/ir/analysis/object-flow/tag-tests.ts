// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9627) Objects that a literal tags, as `{ type: "Binary", … }`, and code that asks for the tag, as `case "Binary":`.
// Such code runs only with the objects that have it, so what it finds in them is not mixed with the others' values.
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import { isNullish, keep, type Known } from "./known.js";

const { SyntaxKind } = api;

/** The code that asks runs only if `subject[key]` is no constant, or one that `mayBe` it. */
export interface TagTest {
  readonly subject: ts.Identifier;
  readonly key: string;
  readonly mayBe: (constant: string) => boolean;
}

/** The text of a literal whose value is `===` to that of another one only if their texts are the same. */
export function constantText(outer: ts.Expression): string | undefined {
  const node = skipOuterExpressions(outer);
  if (api.isStringLiteralLike(node)) return JSON.stringify(node.text);
  return api.isNumericLiteral(node) ? node.text : undefined;
}

/** `node.type` as what `mayBe` asks about. */
function testOf(tag: ts.Expression, mayBe: TagTest["mayBe"]): TagTest[] {
  const node = skipOuterExpressions(tag);
  if (!api.isPropertyAccessExpression(node) || node.questionDotToken || !api.isIdentifier(node.name)) return [];
  const subject = skipOuterExpressions(node.expression);
  return api.isIdentifier(subject) ? [{ subject, key: node.name.text, mayBe }] : [];
}

/** What is known where `condition` is true, or false. */
export function testsOf(condition: ts.Expression, holds: boolean): readonly TagTest[] {
  const node = skipOuterExpressions(condition);
  if (api.isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken)
    return testsOf(node.operand, !holds);
  if (!api.isBinaryExpression(node)) return [];
  const { left, right, operatorToken } = node;
  const { kind } = operatorToken;
  if (kind === (holds ? SyntaxKind.AmpersandAmpersandToken : SyntaxKind.BarBarToken))
    return [...testsOf(left, holds), ...testsOf(right, holds)];
  if (kind !== SyntaxKind.EqualsEqualsEqualsToken && kind !== SyntaxKind.ExclamationEqualsEqualsToken) return [];
  const isEqual = holds === (kind === SyntaxKind.EqualsEqualsEqualsToken);
  const against = (tag: ts.Expression, literal: ts.Expression): TagTest[] => {
    const text = constantText(literal);
    return text === undefined ? [] : testOf(tag, (constant) => (constant === text) === isEqual);
  };
  return [...against(left, right), ...against(right, left)];
}

/** What is known in each clause: control comes from its own label, or from the clause above. */
export function testsOfClauses({ expression, caseBlock }: ts.SwitchStatement): readonly (readonly TagTest[])[] {
  const { clauses } = caseBlock;
  const labels = clauses.map((clause) => (api.isCaseClause(clause) ? constantText(clause.expression) : undefined));
  const isLabel = (clause: ts.CaseOrDefaultClause, index: number, constant: string): boolean =>
    api.isCaseClause(clause) ? labels[index] === undefined || labels[index] === constant : !labels.includes(constant);
  const mayRun = (index: number, constant: string): boolean =>
    isLabel(clauses[index]!, index, constant) ||
    (index > 0 && !leaves(clauses[index - 1]!.statements) && mayRun(index - 1, constant));
  return clauses.map((_, index) => testOf(expression, (constant) => mayRun(index, constant)));
}

/** Whether control never gets behind the last of the statements. */
function leaves(statements: readonly ts.Statement[]): boolean {
  const last = statements.at(-1);
  if (!last) return false;
  if (api.isBlock(last)) return leaves(last.statements);
  return api.isReturnStatement(last) || api.isThrowStatement(last) || api.isBreakOrContinueStatement(last);
}

/** What is known of names in some code. */
export type Tagged = ReadonlyMap<ts.Symbol, readonly TagTest[]>;

/** The same where the tests hold too. */
export function taggedBy(
  tests: readonly TagTest[],
  outer: Tagged | undefined,
  nameOf: (test: TagTest) => ts.Symbol | undefined,
): Tagged | undefined {
  const names = tests.map(nameOf);
  if (!names.some((name) => name)) return outer;
  const tagged = new Map(outer);
  tests.forEach((test, index) => {
    const name = names[index];
    if (name) tagged.set(name, [...(tagged.get(name) ?? []), test]);
  });
  return tagged;
}

/** What `value`, which a name holds, can be where the tests hold. Reading the tag of null or undefined throws. */
export const passing = (tests: readonly TagTest[], value: Known): Known =>
  keep(value, (type) => {
    if (typeof type === "string") return !isNullish(type);
    return tests.every(({ key, mayBe }) => {
      const constant = type.constantOf(key);
      return constant === undefined || mayBe(constant);
    });
  });
