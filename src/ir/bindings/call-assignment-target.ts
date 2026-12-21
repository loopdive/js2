// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { skipTransparentExpressions } from "../../shared/transparent-expressions.js";
import { onPreparedDynamicLane, throwRealmError, type LaneResolver } from "../functions/function-object-lowering.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irDynamic, type IrType, type IrValueId } from "../nodes.js";
import { expressionStatementMutatesAtTopLevel } from "./assignment-statement-shape.js";

interface Host {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: LaneResolver;
  readonly functionCodeStrict?: boolean;
}

/** Annex B call targets are evaluated only after a live iteration starts.
 * Strict code, logical assignments and optional chains remain early errors. */
export function callAssignmentTarget(target: ts.ForInitializer, cx: Host): ts.CallExpression | undefined {
  if (ts.isVariableDeclarationList(target)) return;
  const call = skipTransparentExpressions(target);
  if (
    ts.isCallExpression(call) &&
    !ts.isOptionalChain(call) &&
    cx.functionCodeStrict !== true &&
    onPreparedDynamicLane(cx.resolver)
  )
    return call;
}

type LowerCall<C> = (target: ts.CallExpression, cx: C, hint: IrType) => IrValueId;

/** The call can throw. If it returns, throw before coercion, RHS evaluation or storage. */
export function failCallTarget<C extends Host>(target: ts.CallExpression, cx: C, lower: LowerCall<C>): IrValueId {
  lower(target, cx, irDynamic());
  return throwRealmError("%ReferenceError%", "Invalid left-hand side in assignment", cx.builder);
}

export function callTargetMutation<C extends Host>(
  expr: ts.Expression,
  cx: C,
  lower: LowerCall<C>,
): IrValueId | undefined {
  if (!expressionStatementMutatesAtTopLevel(expr)) return;
  const operand = ts.isBinaryExpression(expr)
    ? expr.left
    : ts.isPrefixUnaryExpression(expr) || ts.isPostfixUnaryExpression(expr)
      ? expr.operand
      : undefined;
  const call = operand && callAssignmentTarget(operand, cx);
  if (call) return failCallTarget(call, cx, lower);
}
