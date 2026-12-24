// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import { ts } from "../../ts-api.js";
import { stripParens } from "../../shared/binding-writes.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { coerceIrValueToExternref } from "../dynamic/value-coercion.js";
import { onPreparedDynamicLane, type LaneResolver } from "../functions/function-object-lowering.js";
import type { ScopeBinding } from "../from-ast.js";

function receiverField(expression: ts.Expression): string | undefined {
  const node = stripParens(expression);
  return ts.isPropertyAccessExpression(node) &&
    !node.questionDotToken &&
    ts.isIdentifier(node.name) &&
    stripParens(node.expression).kind === ts.SyntaxKind.ThisKeyword
    ? node.name.text
    : undefined;
}

/** Only combine two reads of the same stable syntactic receiver. The runtime verifies both data descriptors. */
function planArrayTailRead(expression: ts.ElementAccessExpression): string | undefined {
  if (expression.questionDotToken || !expression.argumentExpression) return;
  const field = receiverField(expression.expression);
  if (!field) return;
  const index = stripParens(expression.argumentExpression);
  if (!ts.isBinaryExpression(index) || index.operatorToken.kind !== ts.SyntaxKind.MinusToken) return;
  const length = stripParens(index.left);
  const step = stripParens(index.right);
  if (
    !ts.isPropertyAccessExpression(length) ||
    length.questionDotToken ||
    length.name.text !== "length" ||
    receiverField(length.expression) !== field ||
    !ts.isNumericLiteral(step) ||
    Number(step.text) !== 1
  )
    return;
  return field;
}

interface TailReadHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: LaneResolver;
  readonly scope: ReadonlyMap<string, ScopeBinding>;
}

export function lowerArrayTailRead(
  expression: ts.ElementAccessExpression,
  host: TailReadHost,
  ordinaryRead: () => IrValueId,
): IrValueId {
  if (!onPreparedDynamicLane(host.resolver)) return ordinaryRead();
  const field = planArrayTailRead(expression);
  if (!field) return ordinaryRead();
  const receiver = host.scope.get("this");
  if (receiver?.kind !== "local" || receiver.type.kind !== "dynamic") return ordinaryRead();
  if (forcesMiss()) return ordinaryRead();
  const b = host.builder;
  const data = b.emitCall(
    irIntrinsicFuncRef("js.object.try-array-tail-read"),
    [coerceIrValueToExternref(b, receiver.value), coerceIrValueToExternref(b, b.emitStringConst(field))],
    irVal({ kind: "externref" }),
  )!;
  return b.emitIfElseValue(b.emitRefIsNull(data), ordinaryRead, () => b.emitBox(data, irDynamic()), irDynamic());
}
