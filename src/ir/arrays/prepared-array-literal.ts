// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7579) An array literal on the Prepared path is the realm's array (ArrayAccumulation, §13.2.4.1), a dynamic value
 * at its source: one call of `ARRAY_LITERAL_HELPER` over the literal's length (an elision is a hole and counts, a
 * trailing comma does not), then each present element's index and value, evaluated left to right onto the carrier
 * (`dynamicStoreOperand`, the one operand route of a stored value). The legalization writes it as ArrayCreate and the
 * defines (`arrayOf`). A literal with a spread is accumulated element by element (`array-accumulation.ts`).
 * Only the native dynamic lane reaches here: elsewhere the resolver does not give the literal to the realm (#8067).
 */
import { ts } from "../../ts-api.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { dynamicStoreOperand, type FunctionObjectLoweringHost } from "../functions/function-object-lowering.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { ARRAY_LITERAL_HELPER } from "../program/dynamic-realm-calls.js";
import { accumulateArray } from "./array-accumulation.js";

export function lowerPreparedArrayLiteral(
  expr: ts.ArrayLiteralExpression,
  host: FunctionObjectLoweringHost,
): IrValueId {
  const b = host.builder;
  const number = (value: number) => b.emitConst({ kind: "f64", value }, irVal({ kind: "f64" }));
  if (expr.elements.some(ts.isSpreadElement))
    return accumulateArray(b, expr.elements, (element, role) =>
      dynamicStoreOperand(host.lowerExpression(element), element, host, role),
    ).array;
  const length = number(expr.elements.length);
  const entries = expr.elements.flatMap((element, index) =>
    ts.isOmittedExpression(element)
      ? []
      : [number(index), dynamicStoreOperand(host.lowerExpression(element), element, host, "array element")],
  );
  return b.emitCall(irRuntimeFuncRef(ARRAY_LITERAL_HELPER), [length, ...entries], irDynamic())!;
}
