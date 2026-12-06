// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The ambient `Math` methods the IR lowers to semantic intrinsics, shared by selection, call-graph closure and the AST→IR builder. */
import { ts } from "../ts-api.js";
import type { IntrinsicId } from "./intrinsics.js";
import type { IrIntrinsicBackendComposite, IrIntrinsicBackendSequence } from "./nodes.js";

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
  | { readonly arity: 1 | 2; readonly intrinsic: IntrinsicId };

/**
 * Math surface shared by selection, call-graph closure, and the AST→IR builder;
 * `arity` is the method's parameter count ({@link mathCallArgumentsFit}). Every accepted method becomes a versioned semantic
 * intrinsic. `op` remains the selector compatibility signal for the five
 * single-op methods, while `sequence` and `composite` mark closed native
 * multi-op paths; provider selection is performed after middle-end transforms.
 * Keeping arity here prevents selector/builder drift and preserves ambient-
 * Math identity checks.
 */
export const IR_MATH_METHOD_TABLE: Readonly<Record<string, IrMathMethodPlan>> = {
  abs: { arity: 1, intrinsic: "math.abs", op: "f64.abs" },
  sqrt: { arity: 1, intrinsic: "math.sqrt", op: "f64.sqrt" },
  floor: { arity: 1, intrinsic: "math.floor", op: "f64.floor" },
  fround: { arity: 1, intrinsic: "math.fround", sequence: "f64.fround" },
  ceil: { arity: 1, intrinsic: "math.ceil", op: "f64.ceil" },
  clz32: { arity: 1, intrinsic: "math.clz32", composite: "math.clz32" },
  imul: { arity: 2, intrinsic: "math.imul", composite: "math.imul" },
  max: { arity: 2, intrinsic: "math.max", composite: "math.max" },
  min: { arity: 2, intrinsic: "math.min", composite: "math.min" },
  trunc: { arity: 1, intrinsic: "math.trunc", op: "f64.trunc" },
  asin: { arity: 1, intrinsic: "math.asin" },
  acos: { arity: 1, intrinsic: "math.acos" },
  asinh: { arity: 1, intrinsic: "math.asinh" },
  acosh: { arity: 1, intrinsic: "math.acosh" },
  atan: { arity: 1, intrinsic: "math.atan" },
  atanh: { arity: 1, intrinsic: "math.atanh" },
  cbrt: { arity: 1, intrinsic: "math.cbrt" },
  round: { arity: 1, intrinsic: "math.round" },
  sign: { arity: 1, intrinsic: "math.sign" },
  sin: { arity: 1, intrinsic: "math.sin" },
  cos: { arity: 1, intrinsic: "math.cos" },
  tan: { arity: 1, intrinsic: "math.tan" },
  sinh: { arity: 1, intrinsic: "math.sinh" },
  cosh: { arity: 1, intrinsic: "math.cosh" },
  tanh: { arity: 1, intrinsic: "math.tanh" },
  exp: { arity: 1, intrinsic: "math.exp" },
  expm1: { arity: 1, intrinsic: "math.expm1" },
  log: { arity: 1, intrinsic: "math.log" },
  log10: { arity: 1, intrinsic: "math.log10" },
  log1p: { arity: 1, intrinsic: "math.log1p" },
  log2: { arity: 1, intrinsic: "math.log2" },
  pow: { arity: 2, intrinsic: "math.pow" },
  atan2: { arity: 2, intrinsic: "math.atan2" },
};

/** The plan of Math method `name`: an own key of the table only, so an inherited name (`toString`) has none. */
export function mathMethodPlan(name: string): IrMathMethodPlan | undefined {
  return Object.hasOwn(IR_MATH_METHOD_TABLE, name) ? IR_MATH_METHOD_TABLE[name] : undefined;
}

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
