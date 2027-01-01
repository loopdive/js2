// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9978) `array.fill(value, start, end)` and the statement `array.set(source, offset)` for memory of numbers. */
import type { ts } from "../../ts-api.js";
import { emitRelativeRange } from "../array-methods/relative-index.js";
import { holdsIntegers } from "../core/number-buffers.js";
import type { NumberBufferWrite, NumberMemory } from "../dynamic/source-number-buffers.js";
import { irVal, type IrValueId } from "../nodes.js";
import { emitThrowRangeErrorIf } from "../realm/throw-type-error.js";
import {
  asStored,
  lowerStoredValue,
  type NumberBufferLoweringHost,
  numberUnlessMissing,
  toF64,
} from "./number-buffer-lowering.js";
import { accessMemory, loadNumber, loadStored } from "./number-memory-access.js";
import { I32, i32, placeLoop } from "./place-loops.js";

const F64 = irVal({ kind: "f64" });

type Fill = Extract<NumberBufferWrite, { method: "fill" }>;
type Copy = Extract<NumberBufferWrite, { method: "set" }>;

/** Whether `call` is a statement that does so. */
export function lowerNumberBufferWrite(call: ts.CallExpression, host: NumberBufferLoweringHost): boolean {
  const write = host.resolver?.numberVectors?.buffers.writeOf(call);
  if (!write) return false;
  if (write.method === "fill") lowerFill(write, host);
  else lowerCopy(write, host);
  return true;
}

/** (#10846) The array of a `fill` whose value is used. */
export function lowerFilledArray(call: ts.CallExpression, host: NumberBufferLoweringHost): IrValueId | undefined {
  const write = host.resolver?.numberVectors?.buffers.writeOf(call);
  if (write?.method !== "fill") return undefined;
  const array = host.lowerArray(write.array);
  lowerFill(write, { ...host, lowerArray: () => array });
  return array;
}

function lowerFill({ array, memory, value, start, end }: Fill, host: NumberBufferLoweringHost): void {
  const { builder } = host;
  const elements = accessMemory(array, memory, "fill", host);
  const number = asStored(lowerStoredValue(value, memory, host), memory, builder);
  // An `undefined` end is none, so the range goes up to the length.
  const from = start && lowerPlace(start, host);
  const to = end && lowerPlace(end, host, () => toF64(elements.length(), builder));
  const range = emitRelativeRange(builder, { start: from, end: to }, elements.length());
  placeLoop(builder, ...range, (place) => elements.set(place, number));
}

/** Upward: only an array copied onto itself shares its memory with the target. */
function lowerCopy({ array, memory, source, from, offset }: Copy, host: NumberBufferLoweringHost): void {
  const { builder } = host;
  const elements = accessMemory(array, memory, "set", host);
  const copied = accessMemory(source, from, "length", host);
  const start = offset && builder.emitUnary("i32.trunc_sat_f64_s", lowerPlace(offset, host), I32);
  const length = copied.length();
  if (start !== undefined || !fitsInto(from, memory)) {
    const room = builder.emitBinary("i32.sub", elements.length(), length, I32);
    throwUnlessWithin(start ?? i32(builder, 0), room, host);
  }
  const load = holdsIntegers(memory) && holdsIntegers(from) ? loadStored : loadNumber;
  placeLoop(builder, i32(builder, 0), length, (place) => {
    const value = asStored(load(copied, place, from, builder), memory, builder);
    elements.set(start === undefined ? place : builder.emitBinary("i32.add", start, place, I32), value);
  });
}

const fitsInto = (from: NumberMemory, { length }: NumberMemory): boolean =>
  from.length !== undefined && length !== undefined && from.length <= length;

/** The RangeError unless `0 <= start <= room`; there may be less than no room. */
function throwUnlessWithin(start: IrValueId, room: IrValueId, { builder }: NumberBufferLoweringHost): void {
  const isBefore = builder.emitBinary("i32.lt_s", start, i32(builder, 0), I32);
  const isBehind = builder.emitBinary("i32.gt_s", start, room, I32);
  emitThrowRangeErrorIf(builder, builder.emitBinary("i32.or", isBefore, isBehind, I32), "offset is out of bounds");
}

/** The f64 of a place; `missing` stands for `undefined`, by default NaN, which names the place 0. */
function lowerPlace(
  place: ts.Expression,
  { builder, lowerValue }: NumberBufferLoweringHost,
  missing = () => builder.emitConst({ kind: "f64", value: NaN }, F64),
): IrValueId {
  return toF64(numberUnlessMissing(lowerValue(place), missing, builder), builder);
}
