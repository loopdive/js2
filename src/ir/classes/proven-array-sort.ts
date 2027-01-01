// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10807) `sort` of a proven array. Undefined and holes, which are the same there (`proven-arrays.ts`), go to the end.
 */
import type { ts } from "../../ts-api.js";
import { advance, declarePlace, indexLoop, placeLoop } from "../arrays/place-loops.js";
import { emitMergeSort, isAbove, isTextAfter, type SortsAfter } from "../arrays/vector-merge-sort.js";
import type { IrFunctionBuilder } from "../builder.js";
import { IN_BOUNDS, type IrValueId } from "../core/nodes.js";
import { newSlot } from "../lowering/slots.js";
import { functionGiven } from "./proven-array-callbacks.js";
import {
  type ArrayElements,
  arrayElements,
  blankContent,
  optionalNumbers,
  storeElement,
} from "./proven-array-elements.js";
import { when } from "./proven-array-forms.js";
import { type ElementKey, number, numberKey, word } from "./proven-array-keys.js";
import { growingVector } from "./proven-array-making.js";
import { textOr } from "./proven-array-texts.js";
import { growingArray } from "./proven-array-views.js";
import type { SealedCallSource } from "./sealed-calls.js";
import type { SealedArrayCall } from "./sealed-facts.js";
import { F64, I32, type SealedShapes } from "./sealed-shapes.js";
import { boxed } from "./sealed-values.js";

/** `a.sort(…)`. The comparison function can change the array: the elements are stored once it has run for the last time. */
export function sortArray(
  call: ts.CallExpression,
  builder: IrFunctionBuilder,
  receiver: IrValueId,
  known: SealedArrayCall,
  shapes: SealedShapes,
  source: SealedCallSource,
): IrValueId {
  const [callback] = call.arguments;
  const after = callback ? byFunction(builder, callback, known, source) : byText(builder);
  const array = growingArray(builder, receiver, known, shapes);
  // A vector of numbers holds each of them, one of int32s does not.
  const elements = known.elements === "int32" ? optionalNumbers(builder) : arrayElements(builder, known, shapes);
  const { type, loaded, stored, from, isHole, hole } = elements;
  const length = array.length();
  const eachPresent = (then: (content: IrValueId, key: ElementKey) => void, start?: IrValueId) => {
    const visit = (index: IrValueId) => {
      const key = numberKey(builder, index);
      const content = array.read(key);
      when(builder, builder.emitUnary("i32.eqz", isHole(content), I32), () => then(content, key));
    };
    indexLoop(builder, length, visit, start);
  };
  const asNumber = (place: IrValueId) => builder.emitUnary("f64.convert_i32_s", place, F64);
  const places = () => declarePlace(builder, "__present", word(builder, 0));
  // Counted first, because a long array can have few of them.
  const counted = places();
  eachPresent(() => advance(builder, counted));
  const count = builder.emitSlotRead(counted);
  const lists = [vectorFor(builder, elements, count), vectorFor(builder, elements, count)] as const;
  const filled = places();
  eachPresent((content) => {
    builder.emitVecSet(lists[0], builder.emitSlotRead(filled), stored(content), IN_BOUNDS);
    advance(builder, filled);
  });
  const sorted = emitMergeSort(builder, { length: count, element: type, lists }, (left, right) =>
    after(from(loaded(left)), from(loaded(right))),
  );
  placeLoop(builder, word(builder, 0), count, (place) =>
    array.write(numberKey(builder, asNumber(place)), loaded(builder.emitVecGet(sorted, place, type, IN_BOUNDS))),
  );
  eachPresent((_, key) => array.write(key, hole()), asNumber(count));
  return receiver;
}

/** A vector with room for `length` elements. */
function vectorFor(builder: IrFunctionBuilder, elements: ArrayElements, length: IrValueId): IrValueId {
  const vector = growingVector(builder, elements, []);
  const last = () => builder.emitBinary("i32.sub", length, word(builder, 1), I32);
  when(builder, length, () => storeElement(builder, elements, vector, last(), blankContent(elements)));
  return vector;
}

const byText =
  (builder: IrFunctionBuilder): SortsAfter =>
  (left, right) => {
    const textOf = (value: IrValueId) => textOr(builder, value, () => builder.emitStringConst("null"));
    return isTextAfter(builder, textOf(left), textOf(right));
  };

function byFunction(
  builder: IrFunctionBuilder,
  callback: ts.Expression,
  { read }: SealedArrayCall,
  source: SealedCallSource,
): SortsAfter {
  const run = functionGiven(builder, callback, source);
  const toNumber = (value: IrValueId): IrValueId => {
    const type = builder.typeOf(value);
    return type.kind === "val" && type.val.kind === "f64" ? value : builder.emitDynToNumber(boxed(builder, value));
  };
  const answer = () => {
    const slot = newSlot(builder, "__order", "f64", number(builder, NaN));
    return { ...slot, write: (value: IrValueId) => slot.write(toNumber(value)) };
  };
  return (...given) => {
    const values = given.slice(0, read).map((value) => boxed(builder, value));
    return isAbove(builder, toNumber(run(values, answer)!));
  };
}
