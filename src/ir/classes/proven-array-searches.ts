// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9979) `includes` and `indexOf` of a proven array. No code of the program runs meanwhile. */
import type { ts } from "../../ts-api.js";
import type { SearchingMethod } from "../analysis/object-flow/array-methods.js";
import { emitRelativePlace } from "../array-methods/relative-index.js";
import { indexLoop } from "../arrays/place-loops.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { emitF64IsHole } from "../numeric/f64-undefined-marker.js";
import { provenArray, when } from "./proven-array-forms.js";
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
  const isWanted = equals(builder, wanted!, method === "includes");
  const place = noPlace(builder);
  indexLoop(
    builder,
    count,
    (index, leave) =>
      when(builder, isWanted(at(index)), () => {
        place.write(index);
        leave();
      }),
    start,
  );
  return method === "includes" ? isPlace(builder, place.read()) : place.read();
}

/** Whether a value is `wanted`, by `===`. `findsNaN`: or both are NaN, as SameValueZero has it. */
function equals(builder: IrFunctionBuilder, wanted: IrValueId, findsNaN: boolean): Test {
  const or = (one: IrValueId, other: IrValueId) => builder.emitBinary("i32.or", one, other, I32);
  const and = (one: IrValueId, other: IrValueId) => builder.emitBinary("i32.and", one, other, I32);
  const known = knownNumber(builder, wanted);
  const isNotANumber = (value: IrValueId) => builder.emitBinary("f64.ne", value, value, I32);
  const isHole = known && findsNaN ? emitF64IsHole(builder, known) : undefined;
  const sameNumber = (number: IrValueId) => {
    const isEqual = builder.emitBinary("f64.eq", number, known!, I32);
    if (!isHole) return isEqual;
    // A hole is a NaN that stands for undefined.
    const isSameHole = builder.emitBinary("i32.eq", emitF64IsHole(builder, number), isHole, I32);
    return or(isEqual, and(and(isNotANumber(number), isNotANumber(known!)), isSameHole));
  };
  const dynamic = boxed(builder, wanted);
  const isUnlikeItself = (value: IrValueId) => builder.emitDynEq(value, value, { loose: false, negate: true });
  const same = (value: IrValueId) => {
    const isEqual = builder.emitDynEq(value, dynamic, { loose: false, negate: false });
    return findsNaN ? or(isEqual, and(isUnlikeItself(value), isUnlikeItself(dynamic))) : isEqual;
  };
  return (value) => {
    const content = known && knownNumber(builder, value);
    return content === undefined ? same(boxed(builder, value)) : sameNumber(content);
  };
}
