// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9091) `new Uint8Array(n)`, `new Uint8Array([1, 2])` and (#10800) `new Uint8Array(list)` where the typed array is a value (`number-memory-access.ts`). */
import { MAX_BYTE_LENGTH, TYPED_LENGTH_PREFIX } from "../../runtime/contracts/realm-buffer-family.js";
import type { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { BUFFER_LAYOUTS, typedArrayType } from "../core/number-buffers.js";
import { isTable } from "../dynamic/number-memory-allocations.js";
import type { NumberMemory } from "../dynamic/source-number-buffers.js";
import { irVal, type IrValueId } from "../nodes.js";
import { lowerPrimitiveToString } from "../strings/primitive-to-string.js";
import { emitThrowRangeErrorIf, type ErrorText } from "../realm/throw-type-error.js";
import { irTypedArrayNewSymbol } from "../vector-runtime.js";
import { asStored, lowerStoredValue, type NumberBufferLoweringHost, toFloat } from "./number-buffer-lowering.js";
import { tableStorage, typedArrayAccess } from "./number-memory-access.js";
import { type ElementsByIndex, I32, i32, placeLoop } from "./place-loops.js";

const F64 = irVal({ kind: "f64" });

/** `undefined` for the typed array that is no such value. */
export function lowerTypedArrayAllocation(
  allocation: ts.NewExpression,
  host: NumberBufferLoweringHost,
): IrValueId | undefined {
  const found = host.resolver?.numberVectors?.buffers.allocationOf(allocation);
  if (!found) return undefined;
  const { builder } = host;
  const { memory, source } = found;
  const array = allocateFor(memory, source, host);
  return memory.struct ? tableStorage(host).make(builder, array, memory) : array;
}

/** The vector of the numbers that the constructor gets, or of as many zeros. */
function allocateFor(memory: NumberMemory, source: ts.Expression, host: NumberBufferLoweringHost): IrValueId {
  const { builder } = host;
  if (!isTable(source)) {
    const list = memory.struct && tableStorage(host).listAt(source, memory);
    return list
      ? copyOfList(list(builder, host.lowerArray(source)), memory, builder)
      : allocate(memory, lowerLength(source, memory, host), builder);
  }
  const values = source.elements.map((value) => asStored(lowerStoredValue(value, memory, host), memory, builder));
  const array = allocate(memory, i32(builder, values.length), builder);
  const elements = typedArrayAccess(array, memory, builder);
  values.forEach((value, place) => elements.set(i32(builder, place), value));
  return array;
}

/** (#10800) The numbers of a list, which can have more than any typed array. */
function copyOfList(list: ElementsByIndex, memory: NumberMemory, builder: IrFunctionBuilder): IrValueId {
  const length = checkedLength(list.length(), memory, builder);
  const array = allocate(memory, length, builder);
  const elements = typedArrayAccess(array, memory, builder);
  placeLoop(builder, i32(builder, 0), length, (place) => {
    const value = list.at(builder.emitUnary("f64.convert_i32_s", place, F64));
    elements.set(place, asStored(value, memory, builder));
  });
  return array;
}

/** An array of zeros. */
function allocate(memory: NumberMemory, length: IrValueId, builder: IrFunctionBuilder): IrValueId {
  const type = typedArrayType(memory);
  const { storage } = BUFFER_LAYOUTS[memory.element];
  return builder.emitCall(irIntrinsicFuncRef(irTypedArrayNewSymbol(storage)), [length], type)!;
}

/** ToIndex, and the RangeError past the longest array of the realm. */
function lowerLength(source: ts.Expression, memory: NumberMemory, host: NumberBufferLoweringHost): IrValueId {
  const { builder } = host;
  // Lowered where the length is known too: a name in it throws before its declaration has run.
  const value = host.lowerValue(source);
  if (memory.length !== undefined && memory.length >= 0 && memory.length <= longestOf(memory))
    return i32(builder, memory.length);
  return checkedLength(toFloat(value, builder), memory, builder);
}

const longestOf = ({ element }: NumberMemory): number => Math.floor(MAX_BYTE_LENGTH / BUFFER_LAYOUTS[element].bytes);

function checkedLength(number: IrValueId, memory: NumberMemory, builder: IrFunctionBuilder): IrValueId {
  const length = builder.emitUnary("f64.trunc", number, F64);
  const message = () =>
    builder.emitStringConcat(
      builder.emitStringConst(TYPED_LENGTH_PREFIX),
      lowerPrimitiveToString(builder, number, "number")!,
    );
  return lowerCheckedLength(length, { longest: longestOf(memory), message }, builder);
}

/** The places of an array of an integral `length`, and the RangeError `message` for one that no array has. */
export function lowerCheckedLength(
  length: IrValueId,
  { longest, message }: { readonly longest: number; readonly message: ErrorText },
  builder: IrFunctionBuilder,
): IrValueId {
  const bound = (value: number): IrValueId => builder.emitConst({ kind: "f64", value }, F64);
  const isInvalid = builder.emitBinary(
    "i32.or",
    builder.emitBinary("f64.lt", length, bound(0), I32),
    builder.emitBinary("f64.gt", length, bound(longest), I32),
    I32,
  );
  emitThrowRangeErrorIf(builder, isInvalid, message);
  return builder.emitUnary("i32.trunc_sat_f64_s", length, I32);
}
