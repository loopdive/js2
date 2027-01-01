// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9115, #9151, #9480) The code that makes a proven array, in one of its two forms (`proven-array-forms.ts`). */
import { ts } from "../../ts-api.js";
import { NO_WORD } from "../../shared/contracts/f64-value-markers.js";
import { i32LiteralValue } from "../analysis/i32-slots.js";
import { type CountedArray, countedArray } from "../analysis/object-flow/array-makers.js";
import { indexLoop } from "../arrays/place-loops.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic, type IrType, irVec } from "../core/types.js";
import type { IrNumberBuffer } from "../core/number-buffers.js";
import { irVecOperationSymbol } from "../core/vector-runtime.js";
import { tableOf } from "../dynamic/number-memory-allocations.js";
import { ARRAY_APPEND_HELPER, ARRAY_LITERAL_HELPER } from "../program/dynamic-realm-calls.js";
import { type ArrayElements, arrayElements } from "./proven-array-elements.js";
import { growingArray } from "./proven-array-views.js";
import { asLength, lengthInVector, numberKey, VECTOR_LIMIT, word } from "./proven-array-keys.js";
import type { SealedCallSource } from "./sealed-calls.js";
import type { MadeArray, SealedArray } from "./sealed-facts.js";
import { CARRIER, F64, FAR_NUMBERS, I32, type SealedShapes } from "./sealed-shapes.js";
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
      void builder.emitCall(irRuntimeFuncRef(ARRAY_APPEND_HELPER), [value, index, boxed(builder, element)], F64);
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

/** The struct of an array that can change; `others` is its second array. */
export function growingStruct(
  builder: IrFunctionBuilder,
  array: SealedArray,
  shapes: SealedShapes,
  vector: IrValueId,
  others: IrValueId = noOthers(builder),
): IrValueId {
  // No null prototype: that is the mark of an instance that stands for undefined.
  const prototype = builder.emitCoerceToExternref(builder.emitDynUndefined());
  const { shape } = shapes.arrayOf(array);
  const parts = [prototype, vector, others];
  if (array.elements === "int32") parts.push(emptyContent(builder, FAR_NUMBERS));
  return builder.emitBox(builder.emitClassNew(shape, parts), irDynamic());
}

/** (#10720) Whether a vector of int32s shows what the element is, without the far one. */
function isInVector(element: ts.Expression): boolean {
  if (ts.isOmittedExpression(element)) return true;
  const value = i32LiteralValue(element);
  return value !== null && value !== NO_WORD;
}

/** (#10758) The numbers of a literal as a buffer that is there before the program runs. */
function constantBuffer(node: ts.ArrayLiteralExpression, isInteger: boolean): IrNumberBuffer | undefined {
  const contents = tableOf(node);
  if (!contents) return undefined;
  return {
    id: `${node.getSourceFile().fileName}:${node.pos}:literal:${contents.join()}`,
    name: "literal",
    element: isInteger ? "int32" : "float64",
    length: contents.length,
    contents,
  };
}

/** The array that a literal, `new Array(…)`, `Array(…)` or `Array.from({ length }, …)` makes. */
export function makeProvenArray(
  builder: IrFunctionBuilder,
  node: ts.Expression,
  array: MadeArray,
  shapes: SealedShapes,
  source: ArraySource,
): IrValueId {
  const elements = arrayElements(builder, array, shapes);
  const { hole, into } = elements;
  const make = (contents: readonly IrValueId[]): IrValueId =>
    growingStruct(builder, array, shapes, growingVector(builder, elements, contents));
  const contentsOf = (nodes: readonly ts.Expression[]): IrValueId[] =>
    nodes.map((each) => (ts.isOmittedExpression(each) ? hole() : into(source.value(each))));
  const makeOf = (nodes: readonly ts.Expression[]): IrValueId => {
    const contents = contentsOf(nodes);
    const areInVector = array.elements !== "int32" || nodes.every(isInVector);
    if (areInVector) return make(contents);
    const made = make([]);
    growingArray(builder, made, array, shapes, elements).push(contents);
    return made;
  };
  if (ts.isArrayLiteralExpression(node)) {
    if (array.form !== "fixed") return makeOf(node.elements);
    const type = { kind: "class", shape: shapes.arrayOf(array).shape } as const;
    const constant = array.canBeShared ? constantBuffer(node, array.elements === "int32") : undefined;
    const made = constant
      ? builder.emitBufferValue(constant, type)
      : vectorOf(builder, elements, contentsOf(node.elements), type);
    return builder.emitBox(made, irDynamic());
  }
  const counted = countedArray(node);
  if (counted) return makeCounted(builder, counted, array, shapes, source);
  const args = (node as ts.NewExpression | ts.CallExpression).arguments ?? [];
  if (args.length !== 1) return makeOf(args);
  const length = source.value(args[0]!);
  const longest = word(builder, array.form === "dense" ? 0 : VECTOR_LIMIT);
  const { index, isBelow } = lengthInVector(builder, numberOf(builder, length, true), longest);
  const ordinary = () => builder.emitCoerceToExternref(source.makeOrdinary(boxed(builder, length)));
  // Not `arrayToFill`: undefined is an element here, and the ordinary code tells it from a length.
  const count = builder.emitSelect(isBelow, index, word(builder, 0), I32);
  const filled = irIntrinsicFuncRef(irVecOperationSymbol("filled", elements.type));
  const holes = builder.emitCall(filled, [elements.stored(hole()), count], irVec(elements.type))!;
  const others = builder.emitIfElseValue(isBelow, () => noOthers(builder), ordinary, CARRIER);
  return growingStruct(builder, array, shapes, holes, others);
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
