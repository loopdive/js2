// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9888) The arrays that take the elements of proven ones: by `slice` and `concat`, and by `...` in a literal. */
import { ts } from "../../ts-api.js";
import { emitRelativePlace } from "../array-methods/relative-index.js";
import { indexLoop } from "../arrays/place-loops.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { type ArrayElements, arrayElements } from "./proven-array-elements.js";
import { iteratedArray, provenElements, throwsForNullish } from "./proven-array-iteration.js";
import { type ElementRange, GrowingArray, growingArray, type ProvenArray, provenArray } from "./proven-array-forms.js";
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
  if (made?.elements !== known.elements || !(array instanceof GrowingArray)) return oneByOne();
  return array.part(range, (vector) => growingStruct(builder, made, shapes, vector), oneByOne);
}

export const joinsLists = (node: ts.Expression): node is ts.ArrayLiteralExpression =>
  ts.isArrayLiteralExpression(node) && node.elements.some(ts.isSpreadElement);

/** The array `made` out of elements and whole arrays, one after the other. */
class JoinedArray {
  readonly #elements: ArrayElements;
  /** The first array is copied as a whole. What follows it in a literal can already change that array. */
  #joined: IrValueId | undefined;

  constructor(
    private readonly builder: IrFunctionBuilder,
    private readonly made: SealedArray,
    private readonly shapes: SealedShapes,
  ) {
    this.#elements = arrayElements(builder, made, shapes);
  }

  /** The array as it is by now. */
  value(): IrValueId {
    const { builder, made, shapes } = this;
    this.#joined ??= growingStruct(builder, made, shapes, growingVector(builder, this.#elements, []));
    return this.#joined;
  }

  addHole = (): void => this.#push(this.#elements.hole());

  add = (element: IrValueId): void => this.#push(this.#elements.into(element));

  #push(content: IrValueId): void {
    growingArray(this.builder, this.value(), this.made, this.shapes, this.#elements).push([content]);
  }

  /** The elements of the `known` array. */
  addAll(array: ProvenArray, known: SealedArray): void {
    const { builder, made, shapes } = this;
    const { length, at } = provenElements(builder, array);
    const count = length();
    if (this.#joined) indexLoop(builder, count, (index) => this.add(at(index)));
    else this.#joined = partOf(builder, array, known, { start: number(builder, 0), end: count }, made, shapes);
  }
}

/** A literal with `...`. */
export function joinArrays(
  builder: IrFunctionBuilder,
  literal: ts.ArrayLiteralExpression,
  made: SealedArray,
  { iterated }: SealedArrays,
  shapes: SealedShapes,
  source: ArraySource,
): IrValueId {
  const joined = new JoinedArray(builder, made, shapes);
  for (const element of literal.elements) {
    if (ts.isOmittedExpression(element)) joined.addHole();
    else if (!ts.isSpreadElement(element)) joined.add(source.value(element));
    else {
      const known = iterated(element.expression);
      const list = source.value(element.expression);
      if (known) joined.addAll(iteratedArray(builder, list, known, shapes), known);
      // Only null or undefined gets here in this copy of the code.
      else throwsForNullish(builder, list);
    }
  }
  return joined.value();
}

/** (#9979) `a.concat(…)`, which gets arrays and values that are none. */
export function concatArrays(
  call: ts.CallExpression,
  builder: IrFunctionBuilder,
  receiver: IrValueId,
  known: SealedArrayCall,
  { iterated }: SealedArrays,
  shapes: SealedShapes,
  { value }: Pick<ArraySource, "value">,
): IrValueId {
  const given = call.arguments.map((argument) => ({ list: value(argument), array: iterated(argument) }));
  const joined = new JoinedArray(builder, known.made!, shapes);
  joined.addAll(provenArray(builder, receiver, known, shapes), known);
  for (const { list, array } of given) {
    if (array) joined.addAll(provenArray(builder, list, array, shapes), array);
    else joined.add(list);
  }
  return joined.value();
}
