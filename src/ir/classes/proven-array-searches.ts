// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9979) `includes` and `indexOf` of a proven array. No code of the program runs meanwhile. */
import type { ts } from "../../ts-api.js";
import type { SearchingMethod } from "../analysis/object-flow/array-methods.js";
import { emitRelativePlace } from "../array-methods/relative-index.js";
import { indexLoop } from "../arrays/place-loops.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { emitF64IsHole } from "../numeric/f64-undefined-marker.js";
import { irBool } from "../numeric/boolean-brand.js";
import { holdsInstances } from "../analysis/object-flow/array-forms.js";
import { when } from "./proven-array-forms.js";
import { provenArray } from "./proven-array-views.js";
import { provenElements } from "./proven-array-iteration.js";
import { number } from "./proven-array-keys.js";
import { isPlace, noPlace } from "./proven-array-slots.js";
import type { SealedCallSource } from "./sealed-calls.js";
import type { SealedArrayCall } from "./sealed-facts.js";
import { I32, type SealedShapes } from "./sealed-shapes.js";
import { boxed, knownNumber, numberOf } from "./sealed-values.js";

type Test = (value: IrValueId) => IrValueId;

/** The call of such a method. */
export function searchArray(
  call: ts.CallExpression,
  method: SearchingMethod,
  builder: IrFunctionBuilder,
  receiver: IrValueId,
  known: SealedArrayCall,
  shapes: SealedShapes,
  { value }: SealedCallSource,
): IrValueId {
  const [wanted, from] = call.arguments.map(value);
  const { length, at } = provenElements(builder, provenArray(builder, receiver, known, shapes));
  const count = length();
  const start = from && emitRelativePlace(builder, numberOf(builder, from, false), () => count);
  // By SameValueZero, or by `===`.
  const findsNaN = method === "includes";
  const wantedNumber =
    known.elements === "value" || holdsInstances(known.elements) ? undefined : knownNumber(builder, wanted!);
  const isWanted =
    wantedNumber === undefined
      ? sameValue(builder, boxed(builder, wanted!), findsNaN)
      : sameNumber(builder, wantedNumber, findsNaN, builder.numberContent(wanted!) !== undefined);
  const comparable = (value: IrValueId) =>
    wantedNumber === undefined ? boxed(builder, value) : knownNumber(builder, value)!;
  const place = noPlace(builder);
  indexLoop(
    builder,
    count,
    (index, leave) =>
      when(builder, isWanted(comparable(at(index))), () => {
        place.write(index);
        leave();
      }),
    start,
  );
  return findsNaN ? isPlace(builder, place.read()) : place.read();
}

/**
 * Whether a number, with a hole for undefined, is `wanted`. `array-methods/vec-search-join.ts` looks for numbers in vectors
 * that no hole can be looked for in.
 */
function sameNumber(builder: IrFunctionBuilder, wanted: IrValueId, findsNaN: boolean, mayBeHole: boolean): Test {
  const isEqual = (value: IrValueId) => builder.emitBinary("f64.eq", value, wanted, I32);
  if (!findsNaN && !mayBeHole) return isEqual;
  const isNotANumber = (value: IrValueId) => builder.emitBinary("f64.ne", value, value, I32);
  const isWantedHole = emitF64IsHole(builder, wanted);
  const isWantedNaN = findsNaN ? isNotANumber(wanted) : isWantedHole;
  return (value) => {
    const isSameHole = builder.emitBinary("i32.eq", emitF64IsHole(builder, value), isWantedHole, I32);
    const areBothNaN = builder.emitBinary("i32.and", isNotANumber(value), isWantedNaN, I32);
    const isSameNaN = builder.emitBinary("i32.and", areBothNaN, isSameHole, I32);
    return builder.emitBinary("i32.or", isEqual(value), isSameNaN, I32);
  };
}

/** Whether any value is `wanted`. */
function sameValue(builder: IrFunctionBuilder, wanted: IrValueId, findsNaN: boolean): Test {
  const isEqual = (value: IrValueId) => builder.emitDynEq(value, wanted, { loose: false, negate: false });
  if (!findsNaN) return isEqual;
  const isNotANumber = (value: IrValueId) => builder.emitDynEq(value, value, { loose: false, negate: true });
  const isWantedNaN = isNotANumber(wanted);
  return (value) =>
    builder.emitIfElseValue(
      isWantedNaN,
      () => isNotANumber(value),
      () => isEqual(value),
      irBool(),
    );
}
