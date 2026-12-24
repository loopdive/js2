// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The ambient `Math` methods the IR lowers to semantic intrinsics, shared by selection, call-graph closure and the AST→IR builder. */
import { mathExtremaOf } from "../../shared/contracts/math-extrema.js";
import {
  NUMERIC_MATH_METHODS,
  REALM_MATH_ALGORITHMS,
  type MathLibraryState,
} from "../../shared/contracts/math-methods.js";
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
  | { readonly arity: 1 | 2; readonly intrinsic: IntrinsicId; readonly library: MathLibraryState };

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
 * ToNumber is NaN, and an extra one is evaluated and dropped (`mathParameters`, `shared/contracts/math-methods.ts`).
 * `min` and `max` are variadic; the builder lowers them with exactly two.
 */
export function mathCallArgumentsFit(plan: IrMathMethodPlan, count: number): boolean {
  return mathExtremaOf(plan.intrinsic) === undefined || count === plan.arity;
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

/** {@link mathCallee} of a method of the table, which answers a number where `Math` is the built-in. */
export function numberMathCallee(callee: ts.Expression): ReturnType<typeof mathCallee> {
  const named = mathCallee(callee);
  return named && IR_MATH_METHOD_TABLE[named.method] ? named : undefined;
}

/** {@link mathCallee} of a call whose arguments the source spells one by one: no `?.()` and no spread. */
export function spelledMathCallee(call: ts.CallExpression): ReturnType<typeof mathCallee> {
  return call.questionDotToken || call.arguments.some(ts.isSpreadElement) ? undefined : mathCallee(call.expression);
}

const EXACT_METHODS: ReadonlySet<string> = new Set(REALM_MATH_ALGORITHMS);

/** (#8832) `member` is the callee of a Math call whose direct form takes these arguments and is exact on every input. */
export function isExactMathCallee(member: ts.PropertyAccessExpression): boolean {
  const call = member.parent;
  if (!ts.isCallExpression(call) || call.expression !== member) return false;
  const callee = spelledMathCallee(call);
  return callee !== undefined && EXACT_METHODS.has(callee.method);
}
