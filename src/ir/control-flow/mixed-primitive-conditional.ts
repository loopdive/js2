// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { isCertifiedBooleanAliasCall } from "../objects/uncurried-object-alias.js";
import type { IrDeclaredPrimitiveExpressionFamily, IrPrimitiveExpressionFamily } from "../modules/module-bindings.js";
import {
  additiveResultFamily,
  isStrictEqualityOperator,
  type AdditiveLane,
} from "../analysis/operand-admissibility.js";
import { skipTransparentExpressions } from "../../shared/transparent-expressions.js";
import { stripParens } from "../../shared/binding-writes.js";

/**
 * #5092 — exact primitive expression grammar shared by selection and build.
 *
 * The checker callbacks establish runtime-value provenance (assertions cannot
 * forge it); this walk then keeps the first mixed-conditional checkpoint free
 * of calls, property reads, allocation, mutation, nullish values, and nested
 * executable owners. Ordinary Phase-1 validation still runs afterwards and
 * remains authoritative for scope/capability details.
 */
export function boundedMixedConditionalPrimitiveFamily(
  expression: ts.Expression,
  classifyPrimitiveExpression: (expr: ts.Expression) => IrPrimitiveExpressionFamily | undefined,
  classifyDeclaredPrimitiveExpression: (expr: ts.Expression) => IrDeclaredPrimitiveExpressionFamily | undefined,
  lane: AdditiveLane,
): IrPrimitiveExpressionFamily | undefined {
  const visit = (node: ts.Expression): IrPrimitiveExpressionFamily | undefined => {
    const family = classifyPrimitiveExpression(node);
    if (family === undefined || classifyDeclaredPrimitiveExpression(node) !== family) return undefined;

    const candidate = skipTransparentExpressions(node);
    if (candidate !== node) return visit(candidate) === family ? family : undefined;
    if (
      ts.isNumericLiteral(candidate) ||
      ts.isStringLiteral(candidate) ||
      ts.isNoSubstitutionTemplateLiteral(candidate) ||
      candidate.kind === ts.SyntaxKind.TrueKeyword ||
      candidate.kind === ts.SyntaxKind.FalseKeyword ||
      ts.isIdentifier(candidate)
    ) {
      return family;
    }
    if (ts.isTypeOfExpression(candidate)) {
      return family === "string" && visit(candidate.expression) !== undefined ? family : undefined;
    }
    if (ts.isPrefixUnaryExpression(candidate)) {
      const operand = visit(candidate.operand);
      if (candidate.operator === ts.SyntaxKind.ExclamationToken) {
        return family === "boolean" && operand !== undefined ? family : undefined;
      }
      if (
        candidate.operator === ts.SyntaxKind.PlusToken ||
        candidate.operator === ts.SyntaxKind.MinusToken ||
        candidate.operator === ts.SyntaxKind.TildeToken
      ) {
        return family === "number" && operand === "number" ? family : undefined;
      }
      return undefined;
    }
    if (ts.isBinaryExpression(candidate)) {
      const left = visit(candidate.left);
      const right = visit(candidate.right);
      switch (candidate.operatorToken.kind) {
        case ts.SyntaxKind.PlusToken:
          return left && right && additiveResultFamily(candidate, left, right, lane) === family ? family : undefined;
        case ts.SyntaxKind.MinusToken:
        case ts.SyntaxKind.AsteriskToken:
        case ts.SyntaxKind.SlashToken:
        case ts.SyntaxKind.PercentToken:
        case ts.SyntaxKind.AsteriskAsteriskToken:
          return family === "number" && left === "number" && right === "number" ? family : undefined;
        case ts.SyntaxKind.LessThanToken:
        case ts.SyntaxKind.LessThanEqualsToken:
        case ts.SyntaxKind.GreaterThanToken:
        case ts.SyntaxKind.GreaterThanEqualsToken:
        case ts.SyntaxKind.EqualsEqualsToken:
        case ts.SyntaxKind.ExclamationEqualsToken:
        case ts.SyntaxKind.EqualsEqualsEqualsToken:
        case ts.SyntaxKind.ExclamationEqualsEqualsToken:
          return family === "boolean" && left !== undefined && left === right ? family : undefined;
        case ts.SyntaxKind.AmpersandAmpersandToken:
        case ts.SyntaxKind.BarBarToken:
          return family === "boolean" && left === "boolean" && right === "boolean" ? family : undefined;
        default:
          return undefined;
      }
    }
    if (ts.isConditionalExpression(candidate)) {
      const condition = visit(candidate.condition);
      const whenTrue = visit(candidate.whenTrue);
      const whenFalse = visit(candidate.whenFalse);
      return condition !== undefined && whenTrue === family && whenFalse === family ? family : undefined;
    }
    return undefined;
  };

  return visit(expression);
}

export interface MixedPrimitiveConditionalArms {
  readonly whenTrue: IrPrimitiveExpressionFamily;
  readonly whenFalse: IrPrimitiveExpressionFamily;
}

/**
 * #5092 — the claim the selector and from-ast's `mixedPrimitiveConditionalClaim`
 * share: both arms are bounded primitives of DIFFERENT families, each boxed
 * into a fresh dynamic carrier, and the condition lowers to an i32 boolean.
 * The condition is a bounded primitive, or (#7272) a strict (in)equality over
 * any operands, `!`, `&&` or `||` of such, or a certified boolean alias call
 * (`__isArray(obj) && name === "length"`). Relational and loose operators
 * keep the operand-family proof: their dynamic-operand lowering does not
 * apply ToPrimitive to an object operand (`0 >= []`, #7289).
 */
export function mixedPrimitiveConditionalArms(
  expr: ts.ConditionalExpression,
  classifyPrimitive: (expr: ts.Expression) => IrPrimitiveExpressionFamily | undefined,
  classifyDeclared: (expr: ts.Expression) => IrDeclaredPrimitiveExpressionFamily | undefined,
  lane: AdditiveLane,
  shadowed: (name: string) => boolean,
): MixedPrimitiveConditionalArms | undefined {
  const familyOf = (e: ts.Expression) =>
    boundedMixedConditionalPrimitiveFamily(e, classifyPrimitive, classifyDeclared, lane);
  const whenTrue = familyOf(expr.whenTrue);
  const whenFalse = familyOf(expr.whenFalse);
  if (whenTrue === undefined || whenFalse === undefined || whenTrue === whenFalse) return undefined;
  const condition = familyOf(expr.condition) !== undefined || booleanResultCondition(expr.condition, shadowed);
  return condition ? { whenTrue, whenFalse } : undefined;
}

function booleanResultCondition(expr: ts.Expression, shadowed: (name: string) => boolean): boolean {
  const e = stripParens(expr);
  if (ts.isCallExpression(e)) return isCertifiedBooleanAliasCall(e, shadowed);
  if (ts.isPrefixUnaryExpression(e)) {
    return e.operator === ts.SyntaxKind.ExclamationToken && booleanResultCondition(e.operand, shadowed);
  }
  if (!ts.isBinaryExpression(e)) return false;
  const op = e.operatorToken.kind;
  if (isStrictEqualityOperator(op)) return true;
  return (
    (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) &&
    booleanResultCondition(e.left, shadowed) &&
    booleanResultCondition(e.right, shadowed)
  );
}
