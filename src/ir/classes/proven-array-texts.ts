// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9979) `join` of a proven array whose elements are texts, numbers, Booleans, null or undefined. */
import type { ts } from "../../ts-api.js";
import { indexLoop } from "../arrays/place-loops.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import type { IrValueId } from "../core/nodes.js";
import { emitNullishTest } from "../control-flow/logical-select.js";
import { emitF64IsHole } from "../numeric/f64-undefined-marker.js";
import { IR_NUMBER_TO_STRING_FN } from "../string-runtime.js";
import { when } from "./proven-array-forms.js";
import { provenArray } from "./proven-array-views.js";
import { provenElements } from "./proven-array-iteration.js";
import { number } from "./proven-array-keys.js";
import { dynamicSlot } from "./proven-array-slots.js";
import type { SealedCallSource } from "./sealed-calls.js";
import type { SealedArrayCall } from "./sealed-facts.js";
import { I32, type SealedShapes } from "./sealed-shapes.js";
import { boxed, knownNumber, unboxed } from "./sealed-values.js";

const STRING = { kind: "string" } as const;

export function joinTexts(
  call: ts.CallExpression,
  builder: IrFunctionBuilder,
  receiver: IrValueId,
  known: SealedArrayCall,
  shapes: SealedShapes,
  { value }: SealedCallSource,
): IrValueId {
  const [given] = call.arguments.map(value);
  const { length, at } = provenElements(builder, provenArray(builder, receiver, known, shapes));
  const comma = () => builder.emitStringConst(",");
  const separator = given === undefined ? comma() : textOr(builder, given, comma);
  const text = dynamicSlot(builder, "__joined", builder.emitStringConst(""));
  const add = (part: IrValueId) => text.write(builder.emitStringConcat(unboxed(builder, text.read(), STRING), part));
  indexLoop(builder, length(), (index) => {
    when(builder, builder.emitBinary("f64.gt", index, number(builder, 0), I32), () => add(separator));
    add(textOr(builder, at(index), () => builder.emitStringConst("")));
  });
  return unboxed(builder, text.read(), STRING);
}

/** The text of `value`, or `absent` for null and undefined. */
export function textOr(builder: IrFunctionBuilder, value: IrValueId, absent: () => IrValueId): IrValueId {
  const operand = builder.boxOperand(value) ?? value;
  if (builder.typeOf(operand).kind === "string") return operand;
  const number = knownNumber(builder, value);
  if (number !== undefined) {
    const text = () => builder.emitCall(irIntrinsicFuncRef(IR_NUMBER_TO_STRING_FN), [number], STRING)!;
    return builder.emitIfElseValue(emitF64IsHole(builder, number), absent, text, STRING);
  }
  const dynamic = boxed(builder, value);
  return builder.emitIfElseValue(
    emitNullishTest(builder, dynamic),
    absent,
    () => builder.emitDynToString(dynamic),
    STRING,
  );
}
