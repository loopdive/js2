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
import { JSON_RESULT } from "../../shared/contracts/json-parse-record.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { dynamicStoreOperand, type FunctionObjectLoweringHost } from "../functions/function-object-lowering.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { ARRAY_LITERAL_HELPER } from "../program/dynamic-realm-calls.js";
import { accumulateArray } from "./array-accumulation.js";

export function lowerPreparedArrayLiteral(
  expr: ts.ArrayLiteralExpression,
  host: FunctionObjectLoweringHost,
): IrValueId {
  const b = host.builder;
  // Keep large tables in the data section. The realm codec creates fresh arrays and own
  // elements without consulting a mutable JSON.parse or the array prototype.
  if (expr.elements.length >= 4096) {
    const table = stringTable(expr);
    if (table) {
      const text = b.emitCoerceToExternref(b.emitStringConst(JSON.stringify(table)));
      const mode = b.emitConst({ kind: "i32", value: JSON_RESULT.value }, irVal({ kind: "i32" }));
      return b.emitCall(irIntrinsicFuncRef("js.object.json-parse"), [text, mode], irDynamic())!;
    }
  }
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

/** Only dense rows of literal strings: no evaluation, holes, conversions or number round trips. */
function stringTable(expr: ts.ArrayLiteralExpression): string[][] | undefined {
  const rows: string[][] = [];
  for (const row of expr.elements) {
    if (!ts.isArrayLiteralExpression(row)) return undefined;
    const cells: string[] = [];
    for (const cell of row.elements) {
      if (!ts.isStringLiteral(cell)) return undefined;
      cells.push(cell.text);
    }
    rows.push(cells);
  }
  return rows;
}
