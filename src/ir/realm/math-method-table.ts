// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The ambient `Math` methods the IR lowers to semantic intrinsics, shared by selection, call-graph closure and the AST→IR builder. */
import { NUMERIC_MATH_METHODS } from "../../shared/contracts/math-methods.js";
import { ts } from "../../ts-api.js";
import type { IntrinsicId } from "../intrinsics.js";
import type { IrIntrinsicBackendComposite, IrIntrinsicBackendSequence } from "../nodes.js";

export type IrMathMethodPlan =
  | {
      readonly arity: 1;
      readonly intrinsic: IntrinsicId;
      readonly op: "f64.abs" | "f64.sqrt" | "f64.floor" | "f64.ceil" | "f64.trunc";
    }
  | {
      readonly arity: 1;
      readonly intrinsic: IntrinsicId;
      readonly sequence: IrIntrinsicBackendSequence;
    }
  | {
      readonly arity: 1 | 2;
      readonly intrinsic: IntrinsicId;
      readonly composite: IrIntrinsicBackendComposite;
    }
  | { readonly arity: 1 | 2; readonly intrinsic: IntrinsicId; readonly library?: "exact" };

/**
 * Math surface shared by selection, call-graph closure, and the AST→IR builder;
 * `arity` is the method's parameter count ({@link mathCallArgumentsFit}). Every accepted method becomes a versioned semantic
 * intrinsic. `op` remains the selector compatibility signal for the five
 * single-op methods, while `sequence` and `composite` mark closed native
 * multi-op paths; provider selection is performed after middle-end transforms.
 * Keeping arity here prevents selector/builder drift and preserves ambient-
 * Math identity checks.
 */
const MATH_METHODS = NUMERIC_MATH_METHODS satisfies Record<string, IrMathMethodPlan>;

/** The table with a null prototype, so an inherited name (`toString`, `constructor`) is no method of it. */
export const IR_MATH_METHOD_TABLE: Readonly<typeof MATH_METHODS & Record<string, IrMathMethodPlan | undefined>> =
  Object.freeze(Object.assign(Object.create(null), MATH_METHODS));

/**
 * A Math call fits its method whatever its argument count (§21.3.2): a missing argument is `undefined`, whose
 * ToNumber is NaN, and an extra one is evaluated and dropped. `min` and `max` are variadic; the builder lowers them
 * with exactly two.
 */
export function mathCallArgumentsFit(plan: IrMathMethodPlan, count: number): boolean {
  return !mathPlanIsVariadic(plan) || count === plan.arity;
}

/** `Math.min` and `Math.max`, which take any number of arguments and convert each. */
export function mathPlanIsVariadic(plan: IrMathMethodPlan): boolean {
  return plan.intrinsic === "math.min" || plan.intrinsic === "math.max";
}

/** A call's argument values as its method's parameters: a missing one is `undefined`, read as `nan()`; an extra one is dropped. */
export function mathParameters<T>(plan: IrMathMethodPlan, values: readonly T[], nan: () => T): T[] {
  return Array.from({ length: plan.arity }, (_, i) => values[i] ?? nan());
}

/**
 * The `Math` receiver and method name of a `Math.<m>` or `Math["<m>"]` callee, whatever `Math` binds; `undefined` for
 * any other callee, an optional one included.
 */
export function mathCallee(
  callee: ts.Expression,
): { readonly receiver: ts.Identifier; readonly method: string } | undefined {
  if (!(ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) || callee.questionDotToken)
    return undefined;
  const receiver = callee.expression;
  if (!ts.isIdentifier(receiver) || receiver.text !== "Math") return undefined;
  if (ts.isPropertyAccessExpression(callee))
    return ts.isIdentifier(callee.name) ? { receiver, method: callee.name.text } : undefined;
  return ts.isStringLiteralLike(callee.argumentExpression)
    ? { receiver, method: callee.argumentExpression.text }
    : undefined;
}
