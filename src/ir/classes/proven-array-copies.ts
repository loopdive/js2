// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9888) The arrays that take the elements of a proven one: by `slice`, and by `...` in a literal. */
import ts from "typescript";
import { emitRelativePlace } from "../array-methods/relative-index.js";
import { indexLoop } from "../arrays/place-loops.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { arrayElements } from "./proven-array-elements.js";
import { iteratedArray, provenElements } from "./proven-array-iteration.js";
import { type ElementRange, growingArray, type ProvenArray, provenArray } from "./proven-array-forms.js";
import { number } from "./proven-array-keys.js";
import { type ArraySource, arrayToFill, growingStruct, growingVector } from "./proven-array-making.js";
import type { SealedArray, SealedArrayCall, SealedArrays } from "./sealed-facts.js";
import { F64, I32, type SealedShapes } from "./sealed-shapes.js";
import { numberOf } from "./sealed-values.js";

/** `a.slice(…)`, which makes a proven array or an ordinary one. */
export function sliceArray(
  call: ts.CallExpression,
  builder: IrFunctionBuilder,
  receiver: IrValueId,
  known: SealedArrayCall,
  shapes: SealedShapes,
  { value }: Pick<ArraySource, "value">,
): IrValueId {
  const array = provenArray(builder, receiver, known, shapes);
  const places = call.arguments.map((argument) => numberOf(builder, value(argument), false));
  const length = array.length();
  const [start = number(builder, 0), end = length] = places.map((place) => {
    const from = emitRelativePlace(builder, place, () => length);
    return builder.emitSelect(builder.emitBinary("f64.lt", from, length, I32), from, length, F64);
  });
  return partOf(builder, array, known, { start, end }, known.made, shapes);
}

/** The array `made` with the elements of the `known` one that the range has. */
function partOf(
  builder: IrFunctionBuilder,
  array: ProvenArray,
  known: SealedArray,
  range: ElementRange,
  made: SealedArray | undefined,
  shapes: SealedShapes,
): IrValueId {
  const oneByOne = () => {
    const { start, end } = range;
    const isEmpty = builder.emitBinary("f64.le", end, start, I32);
    const none = number(builder, 0);
    const count = builder.emitSelect(isEmpty, none, builder.emitBinary("f64.sub", end, start, F64), F64);
    const filled = arrayToFill(builder, made, shapes, count);
    const { at } = provenElements(builder, array);
    indexLoop(builder, count, (index) => filled.store(index, at(builder.emitBinary("f64.add", start, index, F64))));
    return filled.value;
  };
  if (made?.elements !== known.elements) return oneByOne();
  return array.part(range, (vector) => growingStruct(builder, made, shapes, vector), oneByOne);
}

/** A literal with `...`, or undefined for any other. */
export function joinArrays(
  builder: IrFunctionBuilder,
  literal: ts.Expression,
  made: SealedArray,
  { iterated }: SealedArrays,
  shapes: SealedShapes,
  source: ArraySource,
): IrValueId | undefined {
  if (!ts.isArrayLiteralExpression(literal) || !literal.elements.some(ts.isSpreadElement)) return undefined;
  const elements = arrayElements(builder, made, shapes);
  /** The first list is copied as a whole. What follows it can already change that list. */
  let joined: IrValueId | undefined;
  const push = (content: () => IrValueId) => {
    joined ??= growingStruct(builder, made, shapes, growingVector(builder, elements, []));
    growingArray(builder, joined, made, shapes, elements).push([content()]);
  };
  for (const element of literal.elements) {
    if (ts.isOmittedExpression(element)) push(elements.hole);
    else if (!ts.isSpreadElement(element)) push(() => elements.into(source.lower(element)));
    else {
      const known = iterated(element.expression);
      const array = iteratedArray(builder, source.value(element.expression), known, shapes);
      if (!known || !array) continue;
      const { length, at } = provenElements(builder, array);
      const count = length();
      if (joined) indexLoop(builder, count, (index) => push(() => elements.into(at(index))));
      else joined = partOf(builder, array, known, { start: number(builder, 0), end: count }, made, shapes);
    }
  }
  return joined;
}
