// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9872) A list of numbers and an array that is known to hold nothing but numbers have the same storage, so one of them
 * can take that of the other. `ownership.ts` says where no copy is needed.
 */
import type { IrClassShape, IrValueId } from "../../../ir/core/nodes.js";
import type { IrFunctionBuilder } from "../../../ir/builder.js";
import { irIntrinsicFuncRef } from "../../../ir/core/callable-bindings.js";
import { irVec } from "../../../ir/core/types.js";
import { irVecOperationSymbol } from "../../../ir/core/vector-runtime.js";
import { arrayOfNumbers, withNumbersOf } from "../../../ir/classes/number-arrays.js";
import type { PythonBody, PythonValue } from "../body.js";
import { EXTERNREF, F64, I32, type ListType } from "../types.js";

/** The storage of `array` as a `list`, or null where it holds something that has to be looked at one by one. */
export function sharedNumbers(
  body: PythonBody,
  array: IrValueId,
  type: ListType,
  shape: IrClassShape | undefined,
  isLent: boolean,
): IrValueId {
  const { builder } = body;
  const none = noList(builder);
  if (!shape) return none();
  return withNumbersOf(
    builder,
    array,
    shape,
    EXTERNREF,
    (id) => {
      const list: PythonValue = { type, id };
      const fits = body.callPrelude(type.element === "int" ? "_holds_ints" : "_holds_floats", list);
      const taken = () => builder.emitCoerceToExternref(isLent ? id : copied(body, id));
      return builder.emitIfElseValue(fits.id, taken, none, EXTERNREF);
    },
    none,
  );
}

/** An array with what `list` holds, or null where `array` shows that the program has this one in another form. */
export function adoptedNumbers(
  body: PythonBody,
  list: PythonValue,
  array: IrValueId,
  shape: IrClassShape | undefined,
  isGiven: boolean,
): IrValueId {
  const { builder } = body;
  const none = noList(builder);
  if (!shape) return none();
  const made = () => {
    const vector = isGiven ? list.id : copied(body, list.id);
    return builder.emitCoerceToExternref(arrayOfNumbers(builder, vector, shape));
  };
  return withNumbersOf(builder, array, shape, EXTERNREF, made, none);
}

const noList = (builder: IrFunctionBuilder) => () => builder.emitConst({ kind: "null", ty: EXTERNREF }, EXTERNREF);

function copied({ builder }: PythonBody, list: IrValueId): IrValueId {
  const slice = irIntrinsicFuncRef(irVecOperationSymbol("slice", F64));
  const start = builder.emitConst({ kind: "i32", value: 0 }, I32);
  return builder.emitCall(slice, [list, start, builder.emitVecLenI32(list)], irVec(F64))!;
}
