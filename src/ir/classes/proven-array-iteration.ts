// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Proven arrays whose elements some code reads in turn: `for-of` (#9848), and `[...a]` (#9888). */
import type { ElementsByIndex } from "../arrays/place-loops.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic } from "../core/types.js";
import { IR_DYN_FOR_OF_ARRAY } from "../../shared/contracts/dynamic-for-of-helper.js";
import { throwIfNullish } from "./present-values.js";
import { type ProvenArray, provenArray } from "./proven-array-forms.js";
import { numberKey } from "./proven-array-keys.js";
import type { SealedArray } from "./sealed-facts.js";
import type { SealedShapes } from "./sealed-shapes.js";

/** The array, or the exception for null and undefined, which have no iterator. Where it is no array, it is only those. */
export function iteratedArray(
  builder: IrFunctionBuilder,
  iterated: IrValueId,
  known: SealedArray | undefined,
  shapes: SealedShapes,
): ProvenArray | undefined {
  const iterate = () => void builder.emitCall(irRuntimeFuncRef(IR_DYN_FOR_OF_ARRAY), [iterated], irDynamic());
  if (!known) {
    iterate();
    return undefined;
  }
  const present = known.mayBeNullish ? throwIfNullish(builder, iterated, iterate) : iterated;
  return provenArray(builder, present, known, shapes);
}

export const provenElements = (builder: IrFunctionBuilder, array: ProvenArray): ElementsByIndex => ({
  length: () => array.length(),
  at: (index) => array.elements.from(array.read(numberKey(builder, index))),
});
