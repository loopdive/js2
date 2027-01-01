// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10831) `fill` and `reverse` of a proven array, which keep its length. */
import type { ts } from "../../ts-api.js";
import { advance, declarePlace, indexLoop, isBefore, whileLoop } from "../arrays/place-loops.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { numberKey, placeKey, relativeRange, word } from "./proven-array-keys.js";
import { growingArray } from "./proven-array-views.js";
import type { SealedCallSource } from "./sealed-calls.js";
import type { SealedArrayCall } from "./sealed-facts.js";
import { I32, type SealedShapes } from "./sealed-shapes.js";
import { numberOf } from "./sealed-values.js";

export function fillArray(
  call: ts.CallExpression,
  builder: IrFunctionBuilder,
  receiver: IrValueId,
  known: SealedArrayCall,
  shapes: SealedShapes,
  { value }: SealedCallSource,
): IrValueId {
  const array = growingArray(builder, receiver, known, shapes);
  const [given, ...bounds] = call.arguments.map(value);
  const content = array.elements.into(given!);
  const places = bounds.map((place) => numberOf(builder, place, false));
  const { start, end } = relativeRange(builder, places, array.length());
  indexLoop(builder, end, (index) => array.write(numberKey(builder, index), content), start);
  return receiver;
}

export function reverseArray(
  builder: IrFunctionBuilder,
  receiver: IrValueId,
  known: SealedArrayCall,
  shapes: SealedShapes,
): IrValueId {
  const array = growingArray(builder, receiver, known, shapes);
  const length = builder.emitUnary("i32.trunc_sat_f64_u", array.length(), I32);
  const start = declarePlace(builder, "__start", word(builder, 0));
  const end = declarePlace(builder, "__end", length);
  const step = () => {
    builder.emitSlotWrite(end, builder.emitBinary("i32.sub", builder.emitSlotRead(end), word(builder, 1), I32));
    const [low, high] = [start, end].map((slot) => placeKey(builder, builder.emitSlotRead(slot)));
    const [first, last] = [array.read(low!), array.read(high!)];
    array.write(low!, last);
    array.write(high!, first);
    advance(builder, start);
  };
  // The one in the middle changes places with itself.
  whileLoop(builder, () => isBefore(builder, start, builder.emitSlotRead(end)), step);
  return receiver;
}
