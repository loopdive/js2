// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8346) Annex B B.3.6 "Runtime Errors for Function Call Assignment Targets": in non-strict code a CallExpression
 * where a simple assignment target is required evaluates the call, then throws a ReferenceError. Evaluation order and
 * the positions: plan/issues/8346-call-expression-assignment-targets.md.
 */
import { ts } from "../../ts-api.js";
import { isImportExpression } from "../../shared/import-calls.js";
import { stripParens } from "../../shared/binding-writes.js";
import type { IrFunctionBuilder } from "../builder.js";
import { type LaneResolver, onPreparedDynamicLane } from "../functions/function-object-lowering.js";
import { throwRealmError } from "../realm/realm-intrinsics.js";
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

/** The position of the target, which names the ReferenceError's message (the texts V8 uses). */
export type CallTargetPosition = "assignment" | "prefix" | "postfix" | "for-loop";

const MESSAGE: Record<CallTargetPosition, string> = {
  assignment: "Invalid left-hand side in assignment",
  prefix: "Invalid left-hand side expression in prefix operation",
  postfix: "Invalid left-hand side expression in postfix operation",
  "for-loop": "Invalid left-hand side in for-loop",
};

/**
 * The CallExpression production `target` is, in non-strict code on the Prepared lane: its AssignmentTargetType is
 * web-compat. `null` for any other target, among them an optional chain (`f?.()`, `a?.b()`), `super(...)` and
 * `import(...)`, which are other productions and stay invalid. The early-error pass rejects those and every
 * strict-code call target where it runs (not in a multi-source `allowJs` compile unless asked), so the lowering states
 * the production itself.
 */
export function webCompatCallTarget(target: ts.Expression, cx: WebCompatTargetContext): ts.CallExpression | null {
  const call = stripParens(target);
  const production =
    ts.isCallExpression(call) &&
    !ts.isOptionalChain(call) &&
    call.expression.kind !== ts.SyntaxKind.SuperKeyword &&
    !isImportExpression(call);
  return production && cx.functionCodeStrict === false && onPreparedDynamicLane(cx.resolver) ? call : null;
}

/** Evaluate the web-compat `call` target, then throw the ReferenceError; the answer is the throw's unreachable value. */
export function lowerCallTargetReferenceError(
  call: ts.CallExpression,
  position: CallTargetPosition,
  cx: CallTargetHost,
): IrValueId {
  cx.lowerDiscarded(call);
  return throwRealmError("%ReferenceError%", MESSAGE[position], cx.builder);
}

/** {@link lowerCallTargetReferenceError} of a {@link webCompatCallTarget}; `null` for any other target. */
export function lowerWebCompatCallTarget(
  target: ts.Expression,
  position: CallTargetPosition,
  cx: CallTargetHost,
): IrValueId | null {
  const call = webCompatCallTarget(target, cx);
  return call === null ? null : lowerCallTargetReferenceError(call, position, cx);
}
