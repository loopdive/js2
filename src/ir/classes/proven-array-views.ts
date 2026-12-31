// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9115, #10720) The form (`proven-array-forms.ts`, `proven-array-words.ts`) in which a site sees a proven array. */
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { arrayElements } from "./proven-array-elements.js";
import { GrowingArray, ProvenArray } from "./proven-array-forms.js";
import { WordArray } from "./proven-array-words.js";
import type { SealedArray } from "./sealed-facts.js";
import type { SealedShapes } from "./sealed-shapes.js";
import { provenInstance } from "./sealed-values.js";

/** `value`, which is a growing one of the `array`s. A caller that converts values before it has the array gives `elements`. */
export function growingArray(
  builder: IrFunctionBuilder,
  value: IrValueId,
  array: SealedArray,
  shapes: SealedShapes,
  elements = arrayElements(builder, array, shapes),
): GrowingArray {
  const instance = provenInstance(builder, value, shapes.arrayOf(array).shape);
  if (array.elements === "int32") return new WordArray(builder, instance, elements);
  return new GrowingArray(builder, instance, elements, array.form === "dense");
}

/** `value`, which is one of the `array`s, for reading. */
export function provenArray(
  builder: IrFunctionBuilder,
  value: IrValueId,
  array: SealedArray,
  shapes: SealedShapes,
): ProvenArray {
  if (array.form !== "fixed") return growingArray(builder, value, array, shapes);
  const vector = provenInstance(builder, value, shapes.arrayOf(array).shape);
  return new ProvenArray(builder, vector, arrayElements(builder, array, shapes));
}
