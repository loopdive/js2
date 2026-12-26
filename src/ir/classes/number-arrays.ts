// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9872) The proven arrays of numbers (`proven-array-forms.ts`), for code that no JavaScript spells. */
import type { IrFunctionBuilder } from "../builder.js";
import type { IrClassShape, IrType, IrValueId } from "../nodes.js";
import { irVec } from "../core/types.js";
import { CARRIER, ELEMENTS_SLOT, F64, OTHERS_SLOT } from "./sealed-shapes.js";

/**
 * What `found` gives for the vector of `value`, where that is an array of the `shape` for numbers with all its elements
 * there, and else what `other` gives. A hole in the vector is a NaN.
 */
export function withNumbersOf(
  builder: IrFunctionBuilder,
  value: IrValueId,
  shape: IrClassShape,
  type: IrType,
  found: (vector: IrValueId) => IrValueId,
  other: () => IrValueId,
): IrValueId {
  const ofArray = () => {
    const array = builder.emitFrameHeld(value, { kind: "class", shape });
    const own = () => found(builder.emitClassGet(array, ELEMENTS_SLOT, irVec(F64)));
    const others = builder.emitClassGet(array, OTHERS_SLOT, CARRIER);
    return builder.emitIfElseValue(builder.emitRefIsNull(others), own, other, type);
  };
  return builder.emitIfElseValue(builder.emitClassInstanceOf(value, shape), ofArray, other, type);
}

/** The array of the `shape` that has `vector`, none of whose numbers is the mark of a hole. */
export const arrayOfNumbers = (builder: IrFunctionBuilder, vector: IrValueId, shape: IrClassShape): IrValueId => {
  // Nothing reads the prototype. A null one is the mark of an instance that stands for undefined.
  const prototype = builder.emitIntrinsic("js.value.undefined", []);
  return builder.emitClassNew(shape, [prototype, vector, builder.emitConst({ kind: "null", ty: CARRIER }, CARRIER)]);
};
