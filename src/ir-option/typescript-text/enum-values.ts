// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9854) The members of an `enum` whose values the source alone tells, as TypeScript evaluates them. */
import { skipTransparentExpressions } from "../../shared/transparent-expressions.js";
import { ts } from "../../ts-api.js";
import type { Meaning } from "./meanings.js";

type EnumValue = number | string;

const { SyntaxKind } = ts;

const UNARY: Partial<Record<ts.SyntaxKind, (value: number) => number>> = {
  [SyntaxKind.PlusToken]: (value) => value,
  [SyntaxKind.MinusToken]: (value) => -value,
  [SyntaxKind.TildeToken]: (value) => ~value,
};

const BINARY: Partial<Record<ts.SyntaxKind, (left: number, right: number) => number>> = {
  [SyntaxKind.BarToken]: (left, right) => left | right,
  [SyntaxKind.AmpersandToken]: (left, right) => left & right,
  [SyntaxKind.CaretToken]: (left, right) => left ^ right,
  [SyntaxKind.LessThanLessThanToken]: (left, right) => left << right,
  [SyntaxKind.GreaterThanGreaterThanToken]: (left, right) => left >> right,
  [SyntaxKind.GreaterThanGreaterThanGreaterThanToken]: (left, right) => left >>> right,
  [SyntaxKind.PlusToken]: (left, right) => left + right,
  [SyntaxKind.MinusToken]: (left, right) => left - right,
  [SyntaxKind.AsteriskToken]: (left, right) => left * right,
  [SyntaxKind.SlashToken]: (left, right) => left / right,
  [SyntaxKind.PercentToken]: (left, right) => left % right,
  [SyntaxKind.AsteriskAsteriskToken]: (left, right) => left ** right,
};

/** The name of a member, which cannot be computed. */
export const memberName = ({ name }: ts.EnumMember): string =>
  ts.isComputedPropertyName(name) ? (name.expression as ts.StringLiteralLike).text : name.text;

export interface EnumValues {
  /** The value of a member, or `undefined` where only the run tells it. */
  valueOfMember(member: ts.EnumMember): EnumValue | undefined;
  /** Whether the syntax alone says that the member is a string: it has no way back to its name. */
  isText(member: ts.EnumMember): boolean;
}

export function enumValues(meaningOf: Meaning): EnumValues {
  const known = new Map<ts.Declaration, EnumValue | undefined>();
  const valueOfMember = (member: ts.EnumMember): EnumValue | undefined => {
    if (!known.has(member)) {
      // A member that names itself has no value yet.
      known.set(member, undefined);
      known.set(member, member.initializer ? evaluate(member.initializer) : next(member));
    }
    return known.get(member);
  };
  /** A member without a value of its own counts on from the one before. */
  const next = (member: ts.EnumMember): number | undefined => {
    const { members } = member.parent;
    const index = members.indexOf(member);
    if (index === 0) return 0;
    const before = valueOfMember(members[index - 1]!);
    return typeof before === "number" ? before + 1 : undefined;
  };
  const named = (node: ts.Expression): EnumValue | undefined => {
    const declaration = meaningOf(node)?.valueDeclaration;
    if (declaration && ts.isEnumMember(declaration)) return valueOfMember(declaration);
    if (!declaration || declaration.getSourceFile().isDeclarationFile)
      return ts.isIdentifier(node) ? GLOBAL_NUMBERS.get(node.text) : undefined;
    const isConstant =
      ts.isVariableDeclaration(declaration) &&
      !declaration.type &&
      (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
    return isConstant && declaration.initializer ? evaluate(declaration.initializer) : undefined;
  };
  const evaluate = (expression: ts.Expression): EnumValue | undefined => {
    const node = skipTransparentExpressions(expression);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
      return named(node);
    if (ts.isPrefixUnaryExpression(node)) {
      const value = evaluate(node.operand);
      return typeof value === "number" ? UNARY[node.operator]?.(value) : undefined;
    }
    if (ts.isTemplateExpression(node))
      return node.templateSpans.reduce<string | undefined>((text, { expression, literal }) => {
        const value = evaluate(expression);
        return text === undefined || value === undefined ? undefined : text + value + literal.text;
      }, node.head.text);
    if (!ts.isBinaryExpression(node)) return undefined;
    const [left, right] = [evaluate(node.left), evaluate(node.right)];
    if (left === undefined || right === undefined) return undefined;
    if (typeof left === "number" && typeof right === "number") return BINARY[node.operatorToken.kind]?.(left, right);
    return node.operatorToken.kind === SyntaxKind.PlusToken ? `${left}${right}` : undefined;
  };
  const isTextSyntax = (expression: ts.Expression): boolean => {
    const node = skipTransparentExpressions(expression);
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) return true;
    if (ts.isBinaryExpression(node))
      return node.operatorToken.kind === SyntaxKind.PlusToken && [node.left, node.right].some(isTextSyntax);
    const named = meaningOf(node)?.valueDeclaration;
    return named !== undefined && ts.isEnumMember(named) && isText(named);
  };
  const texts = new Map<ts.EnumMember, boolean>();
  const isText = (member: ts.EnumMember): boolean => {
    if (!texts.has(member)) {
      // A member that names itself is none.
      texts.set(member, false);
      texts.set(member, member.initializer !== undefined && isTextSyntax(member.initializer));
    }
    return texts.get(member)!;
  };
  return { valueOfMember, isText };
}

const GLOBAL_NUMBERS: ReadonlyMap<string, number> = new Map([
  ["NaN", NaN],
  ["Infinity", Infinity],
]);
