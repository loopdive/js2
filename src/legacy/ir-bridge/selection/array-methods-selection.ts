import { ts } from "../../../ts-api.js";
import { IR_VEC_SEARCH_JOIN_METHODS } from "../../../ir/array-methods/vec-search-join.js";
import type { IrArrayElementFamily } from "../../../ir/array-methods/element-family.js";

export interface IrVecSearchJoinSelection {
  /** Checker-backed element family of the receiver; absent ⇒ admit nothing. */
  readonly elementFamily?: (receiver: ts.Expression) => IrArrayElementFamily | undefined;
  /** Proven primitive family of an argument expression. */
  readonly argumentFamily: (argument: ts.Expression) => string | undefined;
  /**
   * (#7313) A `fromIndex` the lowering takes as a number. Unlike the checker's
   * family, this sees every write to a module binding (`n = "1"`).
   */
  readonly isProvenNumber: (argument: ts.Expression) => boolean;
}

export type IrVecSearchJoinVerdict =
  | { readonly admitted: true }
  | { readonly admitted: false; readonly arm: string; readonly node: ts.Node };

/**
 * `undefined` when `call` is not one of the owned methods (the caller keeps
 * its existing handling), otherwise the admission verdict.
 */
export function selectVecSearchOrJoin(
  call: ts.CallExpression,
  options: IrVecSearchJoinSelection,
): IrVecSearchJoinVerdict | undefined {
  if (!ts.isPropertyAccessExpression(call.expression)) return undefined;
  const method = call.expression.name.text;
  if (!IR_VEC_SEARCH_JOIN_METHODS.has(method)) return undefined;
  const family = options.elementFamily?.(call.expression.expression);
  if (family === undefined) return { admitted: false, arm: "expr-array-search-element-family", node: call };
  if (call.arguments.some(ts.isSpreadElement)) {
    return { admitted: false, arm: "expr-array-search-shape", node: call };
  }
  if (method === "join") {
    if (call.arguments.length > 1) return { admitted: false, arm: "expr-array-join-shape", node: call };
    const separator = call.arguments[0];
    if (separator !== undefined && options.argumentFamily(separator) !== "string") {
      return { admitted: false, arm: "expr-array-join-separator", node: separator };
    }
    return { admitted: true };
  }
  const [value, fromIndex, ...rest] = call.arguments;
  if (value === undefined || rest.length > 0) return { admitted: false, arm: "expr-array-search-shape", node: call };
  if (options.argumentFamily(value) !== family) {
    return { admitted: false, arm: "expr-array-search-value-family", node: value };
  }
  if (fromIndex !== undefined && !options.isProvenNumber(fromIndex)) {
    return { admitted: false, arm: "expr-array-search-from-index", node: fromIndex };
  }
  return { admitted: true };
}
