// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9067) Conditions that the types of their operands decide, such as `typeof module === "undefined"`. What only
// another environment runs counts for nothing in an audit.
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { typeofComparison } from "../../../shared/typeof-comparison.js";
import { ts as api } from "../../../ts-api.js";
import { isNullish, isPrimitive, type Known, type Type } from "./known.js";

const { SyntaxKind } = api;

/** Undefined for an object that is only known by a name. */
function typeofOf(type: Type): string | undefined {
  if (typeof type !== "string") return type.code ? "function" : "object";
  if (type === "null") return "object";
  if (!isPrimitive(type)) return undefined;
  return type === "int32" ? "number" : type;
}

/** What all types agree on; undefined where they do not, or while none is known. */
function common(known: Known, test: (type: Type) => boolean | undefined): boolean | undefined {
  if (known.open) return undefined;
  const answers = new Set([...known.types].map(test));
  return answers.size === 1 ? [...answers][0] : undefined;
}

/** A primitive type does not tell. */
const truthOf = (type: Type): boolean | undefined =>
  typeof type !== "string" ? true : isNullish(type) ? false : undefined;

const { ExclamationEqualsToken: LOOSELY_UNEQUAL, ExclamationEqualsEqualsToken: UNEQUAL } = SyntaxKind;

/**
 * (#9664) Whether the condition can hold, going by the values found so far: `typeof X !== "undefined"` cannot while X
 * has no other value, as a name that only another environment declares never has, nor can `x` or `x !== undefined` for a
 * parameter that no call passes. A value found later only makes more conditions possible, so an unfinished analysis can
 * leave out what runs behind the others.
 */
export function mayHold(condition: ts.Expression, valueAt: (node: ts.Expression) => Known): boolean {
  const node = skipOuterExpressions(condition);
  const areOnly = (operands: readonly ts.Expression[], isSuch: (type: Type) => boolean): boolean =>
    operands.map(valueAt).every(({ types, open }) => !open && [...types].every(isSuch));
  const test = typeofComparison(node);
  if (test) return !(test.isNegated && test.tag === "undefined" && areOnly([test.operand], isUndefined));
  if (!api.isBinaryExpression(node)) return !areOnly([node], isNullish);
  const { left, right, operatorToken } = node;
  switch (operatorToken.kind) {
    case SyntaxKind.AmpersandAmpersandToken:
      return mayHold(left, valueAt) && mayHold(right, valueAt);
    case LOOSELY_UNEQUAL:
      return !areOnly([left, right], isNullish);
    case UNEQUAL:
      return !areOnly([left, right], isUndefined) && !areOnly([left, right], (type) => type === "null");
    default:
      return true;
  }
}

const isUndefined = (type: Type): boolean => type === "undefined";

/** Whether the condition holds each time that it is asked, or never does, going by what `valueAt` gives so far. */
export function decided(condition: ts.Expression, valueAt: (node: ts.Expression) => Known): boolean | undefined {
  const node = skipOuterExpressions(condition);
  const each = (operand: ts.Expression): boolean | undefined => decided(operand, valueAt);
  if (node.kind === SyntaxKind.TrueKeyword) return true;
  if (node.kind === SyntaxKind.FalseKeyword) return false;
  if (api.isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken) {
    const operand = each(node.operand);
    return operand === undefined ? undefined : !operand;
  }
  const test = typeofComparison(node);
  if (test) {
    const isEqual = common(valueAt(test.operand), (type) => {
      const tag = typeofOf(type);
      return tag === undefined ? undefined : tag === test.tag;
    });
    return isEqual === undefined ? undefined : isEqual !== test.isNegated;
  }
  const kind = api.isBinaryExpression(node) ? node.operatorToken.kind : undefined;
  if (
    api.isBinaryExpression(node) &&
    (kind === SyntaxKind.AmpersandAmpersandToken || kind === SyntaxKind.BarBarToken)
  ) {
    const ends = kind === SyntaxKind.BarBarToken;
    const [left, right] = [each(node.left), each(node.right)];
    if (left === ends || right === ends) return ends;
    return left === undefined || right === undefined ? undefined : !ends;
  }
  return common(valueAt(node), truthOf);
}
