// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The operand family, and the JavaScript type, of a value from-ast lowered.
import type { JsTag } from "../../checker/oracle.js";
import { isCommaExpression, skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { asVal, irTypeIsBoolean, type IrType } from "../core/types.js";
import { expressionIsDefinitelyBoolean } from "../numeric/definitely-boolean-expression.js";
import { JS_TAG_DOMAIN } from "../js-tag-domain.js";
import type { OperandFamily } from "./operand-admissibility.js";

/**
 * (#7144) The {@link OperandFamily} of a lowered value: the one mapping from an
 * IrType onto the vocabulary of `analysis/operand-admissibility.ts`, which every
 * typing gate of from-ast (and the selector, over its own proved families) consults.
 * `operand` supplies the boolean proof of an unbranded i32 — the same proof
 * from-ast's `boxConcreteToDynamic` tags with.
 */
export function irOperandFamily(t: IrType, operand: ts.Expression): OperandFamily {
  switch (t.kind) {
    case "dynamic":
      return "dynamic";
    case "string":
      return "string";
    case "vec":
      return asVal(t.elementType)?.kind === "f64" ? "vec<number>" : "vec<other>";
    case "extern":
      return "externref";
    case "class":
    case "object":
    case "closure":
    case "callable":
    case "boxed":
      return "reference";
    case "val":
      break;
    default:
      return "other";
  }
  switch (t.val.kind) {
    case "f64":
      return isValueVoid(operand) ? "undefined" : "number";
    case "i32":
      return irTypeIsBoolean(t) || expressionIsDefinitelyBoolean(operand) ? "boolean" : "int32";
    case "externref":
      return "externref";
    case "ref":
      return "ref";
    case "ref_null":
      return "nullable-ref";
    default:
      return "other";
  }
}

/** A JavaScript type, where `null` is one of its own. */
export type JsValueType = JsTag | "null";

/** The JavaScript type that a lowered value has for certain. */
export function loweredJsType(type: IrType): JsValueType | undefined {
  if (type.kind === "dynamic")
    return type.tag === undefined ? undefined : (JS_TAG_DOMAIN.classOf(type.tag) as JsValueType);
  if (type.kind === "string") return "string";
  if (type.kind === "closure") return "function";
  const scalar = asVal(type);
  if (scalar?.kind === "i32" && scalar.boolean) return "boolean";
  return scalar?.kind === "f64" || scalar?.kind === "i32" ? "number" : undefined;
}

/** A value `void x` (through parens, #7515 TS wrappers, a comma's right side): the f64 NaN sentinel for `undefined`. */
function isValueVoid(operand: ts.Expression): boolean {
  let candidate = skipOuterExpressions(operand);
  while (isCommaExpression(candidate)) candidate = skipOuterExpressions(candidate.right);
  return ts.isVoidExpression(candidate);
}
