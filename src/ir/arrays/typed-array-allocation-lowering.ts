// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9091) `new Uint8Array(n)` and `new Uint8Array([1, 2])` where the typed array is a value (`number-memory-access.ts`). */
import { MAX_BYTE_LENGTH } from "../../runtime/contracts/realm-buffer-family.js";
import type { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { BUFFER_LAYOUTS } from "../core/number-buffers.js";
import { allocationIn, isTable } from "../dynamic/number-memory-allocations.js";
import type { NumberMemory } from "../dynamic/source-number-buffers.js";
import { irVal, type IrValueId } from "../nodes.js";
import { emitThrowRangeErrorIf } from "../realm/throw-type-error.js";
import { irTypedArrayNewSymbol } from "../vector-runtime.js";
import { asStored, lowerStoredValue, type NumberBufferLoweringHost, toF64 } from "./number-buffer-lowering.js";
import { typedArrayAccess, typedArrayType } from "./number-memory-access.js";
import { I32, i32 } from "./place-loops.js";

const F64 = irVal({ kind: "f64" });

/** `undefined` for the typed array that is no such value. */
export function lowerTypedArrayAllocation(
  allocation: ts.NewExpression,
  host: NumberBufferLoweringHost,
): IrValueId | undefined {
  const memory = host.resolver?.numberVectors?.buffers.memoryOf(allocation);
  if (!memory || memory.buffer) return undefined;
  const { builder } = host;
  // The proof of the value admits these two sources (`allocatesNumbers`).
  const source = allocationIn(allocation)!.source as ts.Expression;
  if (!isTable(source)) return allocate(memory, lowerLength(source, memory, host), builder);
  const values = source.elements.map((value) => asStored(lowerStoredValue(value, memory, host), memory, builder));
  const array = allocate(memory, i32(builder, values.length), builder);
  const elements = typedArrayAccess(array, memory, builder);
  values.forEach((value, place) => elements.set(i32(builder, place), value));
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
  const longest = Math.floor(MAX_BYTE_LENGTH / BUFFER_LAYOUTS[memory.element].bytes);
  if (memory.length !== undefined && memory.length >= 0 && memory.length <= longest) return i32(builder, memory.length);
  const length = builder.emitUnary("f64.trunc", toF64(host.lowerValue(source), builder), F64);
  const bound = (value: number): IrValueId => builder.emitConst({ kind: "f64", value }, F64);
  const isInvalid = builder.emitBinary(
    "i32.or",
    builder.emitBinary("f64.lt", length, bound(0), I32),
    builder.emitBinary("f64.gt", length, bound(longest), I32),
    I32,
  );
  emitThrowRangeErrorIf(builder, isInvalid, "Invalid typed array length");
  return builder.emitUnary("i32.trunc_sat_f64_s", length, I32);
}
