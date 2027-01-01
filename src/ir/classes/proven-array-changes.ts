// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10831) `fill` and `reverse` of a proven array, which keep its length. */
import type { ts } from "../../ts-api.js";
import { emitRelativePlaces } from "../array-methods/relative-index.js";
import { indexLoop, whileLoop } from "../arrays/place-loops.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { newSlot } from "../lowering/slots.js";
import { irBool } from "../numeric/boolean-brand.js";
import { number, numberKey } from "./proven-array-keys.js";
import { growingArray } from "./proven-array-views.js";
import type { SealedCallSource } from "./sealed-calls.js";
import type { SealedArrayCall } from "./sealed-facts.js";
import { F64, type SealedShapes } from "./sealed-shapes.js";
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
  const { start, end } = emitRelativePlaces(builder, places, array.length());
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
  const start = newSlot(builder, "__start", "f64", number(builder, 0));
  const end = newSlot(builder, "__end", "f64", array.length());
  const one = number(builder, 1);
  const step = () => {
    end.write(builder.emitBinary("f64.sub", end.read(), one, F64));
    const low = numberKey(builder, start.read());
    const high = numberKey(builder, end.read());
    const [first, last] = [array.read(low), array.read(high)];
    array.write(low, last);
    array.write(high, first);
    start.write(builder.emitBinary("f64.add", start.read(), one, F64));
  };
  // The one in the middle changes places with itself.
  whileLoop(builder, () => builder.emitBinary("f64.lt", start.read(), end.read(), irBool()), step);
  return receiver;
}
