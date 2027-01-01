// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9872) A list of numbers and an array that is known to hold nothing but numbers have the same storage, so one of them
 * can take that of the other. `ownership.ts` says where no copy is needed.
 */
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { IrFunctionBuilder } from "@loopdive/js2-core/ir/builder.js";
import { irIntrinsicFuncRef } from "@loopdive/js2-core/ir/core/callable-bindings.js";
import { irVec } from "@loopdive/js2-core/ir/core/types.js";
import { irVecOperationSymbol } from "@loopdive/js2-core/ir/core/vector-runtime.js";
import type { NumberArrays } from "@loopdive/js2-core/ir/arrays/number-arrays.js";
import type { PythonBody, PythonValue } from "../body.js";
import { EXTERNREF, F64, I32, type ListType } from "../types.js";

/** The storage of `array` as a `list`, or null where it holds something that has to be looked at one by one. */
export function sharedNumbers(
  body: PythonBody,
  array: IrValueId,
  type: ListType,
  arrays: NumberArrays | undefined,
  isLent: boolean,
): IrValueId {
  const { builder } = body;
  const none = noList(builder);
  if (!arrays) return none();
  return arrays.numbersOf(
    builder,
    array,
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
  arrays: NumberArrays | undefined,
  isGiven: boolean,
): IrValueId {
  const { builder } = body;
  const none = noList(builder);
  if (!arrays) return none();
  const made = () => arrays.arrayOf(builder, isGiven ? list.id : copied(body, list.id), none);
  return arrays.numbersOf(builder, array, made, none);
}

const noList = (builder: IrFunctionBuilder) => () => builder.emitConst({ kind: "null", ty: EXTERNREF }, EXTERNREF);

function copied({ builder }: PythonBody, list: IrValueId): IrValueId {
  const slice = irIntrinsicFuncRef(irVecOperationSymbol("slice", F64));
  const start = builder.emitConst({ kind: "i32", value: 0 }, I32);
  return builder.emitCall(slice, [list, start, builder.emitVecLenI32(list)], irVec(F64))!;
}
