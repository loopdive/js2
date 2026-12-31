// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9115, #9151, #9480) The code that makes a proven array, in one of its two forms (`proven-array-forms.ts`). */
import { ts } from "../../ts-api.js";
import { type CountedArray, countedArray } from "../analysis/object-flow/array-makers.js";
import { indexLoop } from "../arrays/place-loops.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic, type IrType, irVec } from "../core/types.js";
import { ARRAY_LITERAL_HELPER } from "../program/dynamic-realm-calls.js";
import { type ArrayElements, arrayElements, setElement } from "./proven-array-elements.js";
import { growingArray, when } from "./proven-array-forms.js";
import { asLength, lengthInVector, numberKey, VECTOR_LIMIT, word } from "./proven-array-keys.js";
import type { SealedCallSource } from "./sealed-calls.js";
import type { SealedArray } from "./sealed-facts.js";
import { CARRIER, I32, type SealedShapes } from "./sealed-shapes.js";
import { boxed, emptyContent, numberOf } from "./sealed-values.js";

/** What the lowering of the code around it supplies. */
export interface ArraySource extends Pick<SealedCallSource, "value" | "callFunction"> {
  /** The call or `new` as an ordinary one, whose length no vector has: it may be no length, or undefined, an element. */
  makeOrdinary(length: IrValueId): IrValueId;
}

/** An array that gets the element of each index below its length, one after the other. */
export interface FilledArray {
  readonly value: IrValueId;
  store(index: IrValueId, element: IrValueId): void;
}

/** (#9848) An array with holes up to `length`: a proven one like `array`, or an ordinary one. Throws for no length. */
export function arrayToFill(
  builder: IrFunctionBuilder,
  array: SealedArray | undefined,
  shapes: SealedShapes,
  length: IrValueId,
): FilledArray {
  if (!array) {
    const value = builder.emitCall(irRuntimeFuncRef(ARRAY_LITERAL_HELPER), [length], irDynamic())!;
    const store = (index: IrValueId, element: IrValueId) =>
      void builder.emitDynMemberSet(value, boxed(builder, index), boxed(builder, element), false);
    return { value, store };
  }
  const elements = arrayElements(builder, array, shapes);
  const value = growingStruct(builder, array, shapes, growingVector(builder, elements, []));
  const own = growingArray(builder, value, array, shapes, elements);
  own.setLength(length);
  return { value, store: (index, element) => own.write(numberKey(builder, index), elements.into(element)) };
}

const noOthers = (builder: IrFunctionBuilder): IrValueId => emptyContent(builder, { kind: "object", type: CARRIER });

const vectorOf = (
  builder: IrFunctionBuilder,
  { type, stored }: ArrayElements,
  contents: readonly IrValueId[],
  as: IrType,
): IrValueId => builder.emitVecNewFixed(contents.map(stored), type, as);

export const growingVector = (
  builder: IrFunctionBuilder,
  elements: ArrayElements,
  contents: readonly IrValueId[],
): IrValueId => vectorOf(builder, elements, contents, irVec(elements.type));

/** The struct of an array that can change; `others` makes its second array. */
export function growingStruct(
  builder: IrFunctionBuilder,
  array: SealedArray,
  shapes: SealedShapes,
  vector: IrValueId,
  others: (vector: IrValueId) => IrValueId = () => noOthers(builder),
): IrValueId {
  // No null prototype: that is the mark of an instance that stands for undefined.
  const prototype = builder.emitCoerceToExternref(builder.emitDynUndefined());
  const { shape } = shapes.arrayOf(array);
  return builder.emitBox(builder.emitClassNew(shape, [prototype, vector, others(vector)]), irDynamic());
}

/** The array that a literal, `new Array(…)`, `Array(…)` or `Array.from({ length }, …)` makes. */
export function makeProvenArray(
  builder: IrFunctionBuilder,
  node: ts.Expression,
  array: SealedArray,
  shapes: SealedShapes,
  source: ArraySource,
): IrValueId {
  const elements = arrayElements(builder, array, shapes);
  const { hole, into } = elements;
  const make = (contents: readonly IrValueId[], others?: (made: IrValueId) => IrValueId): IrValueId =>
    growingStruct(builder, array, shapes, growingVector(builder, elements, contents), others);
  if (ts.isArrayLiteralExpression(node)) {
    const each = (element: ts.Expression) => (ts.isOmittedExpression(element) ? hole() : into(source.value(element)));
    const contents = node.elements.map(each);
    if (array.form !== "fixed") return make(contents);
    const { shape } = shapes.arrayOf(array);
    return builder.emitBox(vectorOf(builder, elements, contents, { kind: "class", shape }), irDynamic());
  }
  const counted = countedArray(node);
  if (counted) return makeCounted(builder, counted, array, shapes, source);
  const args = (node as ts.NewExpression | ts.CallExpression).arguments ?? [];
  if (args.length !== 1) return make(args.map((element) => into(source.value(element))));
  const length = source.value(args[0]!);
  const longest = word(builder, array.form === "dense" ? 0 : VECTOR_LIMIT);
  const { index, isBelow } = lengthInVector(builder, numberOf(builder, length, true), longest);
  const ordinary = () => builder.emitCoerceToExternref(source.makeOrdinary(boxed(builder, length)));
  // Not `arrayToFill`: undefined is an element here, and the ordinary code tells it from a length.
  return make([], (made) => {
    const fill = () => {
      const last = builder.emitBinary("i32.sub", index, word(builder, 1), I32);
      when(builder, index, () => setElement(builder, elements, made, last, hole()));
      return noOthers(builder);
    };
    return builder.emitIfElseValue(isBelow, fill, ordinary, CARRIER);
  });
}

/** (#9848) `Array.from({ length }, element)`, which calls `element` with undefined and each index. */
function makeCounted(
  builder: IrFunctionBuilder,
  { length, element }: CountedArray,
  array: SealedArray,
  shapes: SealedShapes,
  { value, callFunction }: ArraySource,
): IrValueId {
  const count = asLength(builder, numberOf(builder, value(length), true));
  const callee = element && value(element);
  const made = arrayToFill(builder, array, shapes, count);
  if (callee) {
    const none = builder.emitDynUndefined();
    indexLoop(builder, count, (index) => made.store(index, callFunction(callee, [none, boxed(builder, index)])));
  }
  return made.value;
}
