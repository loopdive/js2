// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8346) Annex B "Runtime Errors for Function Call Assignment Targets": in non-strict code a CallExpression may stand
 * where a simple assignment target is required (`f() = v`, `f() op= v`, `f()++`, `++f()`, a for-in or for-of head),
 * its AssignmentTargetType being web-compat rather than invalid. Evaluating the target evaluates the call, and a
 * ReferenceError follows at once: before the right-hand side of `=`, before GetValue of `op=` and `++`, after the
 * step's value in a loop head. A destructuring target is not web-compat and keeps its early error.
 */
import { ts } from "../../ts-api.js";
import { stripParens } from "../../shared/binding-writes.js";
import type { IrFunctionBuilder } from "../builder.js";
import { type LaneResolver, onPreparedDynamicLane, throwRealmError } from "../functions/function-object-lowering.js";
import type { IrValueId } from "../nodes.js";

/** What the rule reads of from-ast's lowering context: the lane and the code's strictness. */
export interface WebCompatTargetContext {
  readonly resolver?: LaneResolver;
  /** Set where the lane knows the code's strictness (`codeStrictness`); web-compat holds in non-strict code only. */
  readonly functionCodeStrict?: boolean;
}

/** What evaluating the target reads: the function under construction and the lowering of a discarded expression. */
export interface CallTargetHost extends WebCompatTargetContext {
  readonly builder: IrFunctionBuilder;
  readonly lowerDiscarded: (expression: ts.Expression) => void;
}

/**
 * The CallExpression production `target` is, in non-strict code on the Prepared lane: its AssignmentTargetType is
 * web-compat. `undefined` for any other target, among them an optional call, `super(...)` and `import(...)`, which
 * are other productions and stay invalid. The early-error pass (`isCallExpressionTarget`, src/compiler/early-errors)
 * rejects those and every strict-code call target before lowering, but only where it runs: a multi-source `allowJs`
 * compile skips it unless asked (`runEarlyErrorsOnAllowJs`), so the lowering states the production itself.
 */
export function webCompatCallTarget(target: ts.Expression, cx: WebCompatTargetContext): ts.CallExpression | undefined {
  const call = stripParens(target);
  const production =
    ts.isCallExpression(call) &&
    !call.questionDotToken &&
    call.expression.kind !== ts.SyntaxKind.SuperKeyword &&
    call.expression.kind !== ts.SyntaxKind.ImportKeyword;
  return production && cx.functionCodeStrict === false && onPreparedDynamicLane(cx.resolver) ? call : undefined;
}

/** Evaluate the web-compat `call` target, then throw the ReferenceError; the answer is the throw's unreachable value. */
export function lowerCallTargetReferenceError(call: ts.CallExpression, cx: CallTargetHost): IrValueId {
  cx.lowerDiscarded(call);
  return throwRealmError("%ReferenceError%", "Invalid left-hand side in assignment", cx.builder);
}

/** {@link lowerCallTargetReferenceError} of a {@link webCompatCallTarget}; `null` for any other target. */
export function lowerWebCompatCallTarget(target: ts.Expression, cx: CallTargetHost): IrValueId | null {
  const call = webCompatCallTarget(target, cx);
  return call ? lowerCallTargetReferenceError(call, cx) : null;
}
