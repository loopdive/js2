// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9872) The proven arrays of numbers (`proven-array-forms.ts`), for code that no JavaScript spells. */
import type { NumberArrays } from "../arrays/number-arrays.js";
import { irVec } from "../core/types.js";
import { VECTOR_LIMIT, word } from "./proven-array-keys.js";
import { CARRIER, ELEMENTS_SLOT, F64, I32, OTHERS_SLOT, type SealedShapes } from "./sealed-shapes.js";

export function numberArraysOf(shapes: SealedShapes): NumberArrays {
  const { shape } = shapes.arrayOf({ form: "growing", elements: "number" });
  return {
    numbersOf: (builder, value, found, other) => {
      const ofArray = () => {
        const array = builder.emitFrameHeld(value, { kind: "class", shape });
        const own = () => found(builder.emitClassGet(array, ELEMENTS_SLOT, irVec(F64)));
        const isWhole = builder.emitRefIsNull(builder.emitClassGet(array, OTHERS_SLOT, CARRIER));
        return builder.emitIfElseValue(isWhole, own, other, CARRIER);
      };
      return builder.emitIfElseValue(builder.emitClassInstanceOf(value, shape), ofArray, other, CARRIER);
    },
    arrayOf: (builder, vector, other) => {
      const made = () => {
        // Nothing reads the prototype. A null one is the mark of an instance that stands for undefined.
        const prototype = builder.emitIntrinsic("js.value.undefined", []);
        const fields = [prototype, vector, builder.emitConst({ kind: "null", ty: CARRIER }, CARRIER)];
        return builder.emitCoerceToExternref(builder.emitClassNew(shape, fields));
      };
      const fits = builder.emitBinary("i32.le_u", builder.emitVecLenI32(vector), word(builder, VECTOR_LIMIT), I32);
      return builder.emitIfElseValue(fits, made, other, CARRIER);
    },
  };
}
