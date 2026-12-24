// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8940) Which numbers are proven to be an int32 that is not -0: literals, the results of bit operations and the
// counters of loops with a known bound. What such a value is stored in keeps the type as long as nothing else arrives.
import { ts } from "../../../ts-api.js";
import { compoundBitwiseToken, i32LiteralValue, isBitwiseToken } from "../i32-slots.js";
import { isI32LoopVarRead } from "../loop-counter.js";
import { asInt32, type Known } from "./known.js";

/** `value` is what the code gives `node`; its type is an int32 where the source proves it. */
export const exactNumber = (node: ts.Expression, value: Known): Known =>
  value.types.has("number") && isInt32(node) ? asInt32(value) : value;

function isInt32(node: ts.Expression): boolean {
  if (ts.isIdentifier(node)) return isI32LoopVarRead(node);
  if (ts.isBinaryExpression(node)) {
    const { kind } = node.operatorToken;
    return isBitwiseToken(kind) || compoundBitwiseToken(kind) !== undefined;
  }
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.TildeToken) return true;
  return i32LiteralValue(node) !== null;
}
