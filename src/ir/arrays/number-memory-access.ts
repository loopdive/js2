// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * How the elements of memory of numbers are reached: (#8886) an instruction names a number buffer, and (#9091) a typed
 * array that is a value is a vector that never grows, with the same elements.
 */
import type { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { BUFFER_LAYOUTS } from "../core/number-buffers.js";
import { irVec } from "../core/types.js";
import type { NumberMemory } from "../dynamic/source-number-buffers.js";
import { type IrType, irVal, type IrValueId } from "../nodes.js";
import { i32 } from "./place-loops.js";

/** Reads and stores elements whose places are in range. */
export interface NumberMemoryAccess {
  readonly length: () => IrValueId;
  readonly get: (place: IrValueId) => IrValueId;
  readonly set: (place: IrValueId, value: IrValueId) => void;
}

export interface NumberMemoryHost {
  readonly builder: IrFunctionBuilder;
  /** Reads the name of a buffer: it throws before the declaration is evaluated. */
  readonly checkInitialized: (name: ts.Expression) => void;
  /** The typed array that is a value. */
  readonly lowerArray: (array: ts.Expression) => IrValueId;
}

const IN_BOUNDS = { inBounds: true } as const;

/** The type of a typed array that is a value. */
export const typedArrayType = ({ element }: Pick<NumberMemory, "element">): IrType =>
  irVec(irVal({ kind: BUFFER_LAYOUTS[element].storage }), true);

/** The memory `array` evaluates to. */
export function accessMemory(array: ts.Expression, memory: NumberMemory, host: NumberMemoryHost): NumberMemoryAccess {
  const { buffer } = memory;
  if (!buffer) return typedArrayAccess(host.lowerArray(array), memory, host.builder);
  const { builder } = host;
  host.checkInitialized(array);
  return {
    length: () => i32(builder, buffer.length),
    get: (place) => builder.emitBufferGet(buffer, place),
    set: (place, value) => builder.emitBufferSet(buffer, place, value),
  };
}

export function typedArrayAccess(
  array: IrValueId,
  { element, length }: NumberMemory,
  builder: IrFunctionBuilder,
): NumberMemoryAccess {
  const held = irVal({ kind: BUFFER_LAYOUTS[element].value });
  return {
    length: () => (length === undefined ? builder.emitVecLenI32(array) : i32(builder, length)),
    get: (place) => builder.emitVecGet(array, place, held, IN_BOUNDS),
    set: (place, value) => builder.emitVecSet(array, place, value, IN_BOUNDS),
  };
}
