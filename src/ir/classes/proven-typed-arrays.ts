// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10028) A typed array of `analysis/object-flow/proven-arrays.ts`: a struct that holds the vector of its numbers, so
 * that a field, a parameter or a result refers to it like to any other struct, also where it can be null. What an access
 * does with the vector is the business of `arrays/number-buffer-lowering.ts`.
 */
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { typedArrayType } from "../core/number-buffers.js";
import { irDynamic } from "../core/types.js";
import type { NumberMemory } from "../dynamic/source-number-buffers.js";
import { throwIfNullish } from "./present-values.js";
import { ELEMENTS_SLOT, type SealedShapes } from "./sealed-shapes.js";
import { provenInstance } from "./sealed-values.js";

export interface TypedArrayStructs {
  /** The typed array of the numbers in `vector`. */
  make(builder: IrFunctionBuilder, vector: IrValueId, memory: NumberMemory): IrValueId;
  /** The vector of `array`; `operation` throws where that is null or undefined. */
  open(builder: IrFunctionBuilder, array: IrValueId, memory: NumberMemory, operation: () => void): IrValueId;
}

export function typedArrayStructs(shapes: Pick<SealedShapes, "arrayOf">): TypedArrayStructs {
  const shapeOf = ({ element }: NumberMemory) => shapes.arrayOf({ form: "typed", elements: element }).shape;
  return {
    make(builder, vector, memory) {
      // No null prototype: that is the mark of an instance that stands for undefined.
      const prototype = builder.emitCoerceToExternref(builder.emitDynUndefined());
      return builder.emitBox(builder.emitClassNew(shapeOf(memory), [prototype, vector]), irDynamic());
    },
    open(builder, array, memory, operation) {
      const present = memory.struct!.mayBeNullish ? throwIfNullish(builder, array, operation) : array;
      const instance = provenInstance(builder, present, shapeOf(memory));
      return builder.emitClassGet(instance, ELEMENTS_SLOT, typedArrayType(memory));
    },
  };
}
