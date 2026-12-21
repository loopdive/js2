// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { dynamicArrayConstruction } from "./dynamic-array-constructors.js";
import { createDataElement } from "./dynamic-array-like.js";
import { forEachArgument } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentCount, argumentOf, realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, numberConst } from "./dynamic-value-types.js";

/** Array called through a value. Only a single argument can denote a length.
 * The other arities define own elements without invoking inherited setters. */
export function arrayCalledThroughValue(
  b: ObjectStaticBuilders,
  { instr, args, argumentVector: vector }: BuiltinCall,
  result: IrValueId,
): IrInstr[] {
  if (vector === undefined) return dynamicArrayConstruction(b, { ...instr, result }, args);
  const [count, one, single] = [b.fresh(), b.fresh(), b.fresh()];
  const first = argumentOf(b, vector, 0);
  return [
    argumentCount(vector, count),
    numberConst(1, one),
    { kind: "binary", op: "f64.eq", lhs: count, rhs: one, result: single, resultType: BOOLEAN },
    b.branch(
      single,
      (r) => [...first.instrs, ...dynamicArrayConstruction(b, { ...instr, result: r }, [first.value])],
      (r) => {
        const zero = b.fresh();
        return [
          realmCall("js.object.create-array", [count], r),
          numberConst(0, zero),
          ...forEachArgument(b, "Array argument index", vector, zero, count, (value, index) =>
            createDataElement(b, r, index, value),
          ),
        ];
      },
      result,
      CARRIER,
    ),
  ];
}
