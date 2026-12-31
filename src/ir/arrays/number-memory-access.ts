// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * How the elements of memory of numbers are reached: (#8886) an instruction names a number buffer, and (#9091) a typed
 * array that is a value is a vector that never grows, with the same elements. (#10028) A struct can hold that vector.
 */
import type { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { TypedArrayStructs } from "../classes/proven-typed-arrays.js";
import { BUFFER_LAYOUTS, holdsIntegers, type IrNumberBuffer } from "../core/number-buffers.js";
import type { NumberMemory } from "../dynamic/source-number-buffers.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { I32, i32 } from "./place-loops.js";

/** Reads and stores elements whose places are in range. */
export interface NumberMemoryAccess {
  readonly length: () => IrValueId;
  readonly get: (place: IrValueId) => IrValueId;
  readonly set: (place: IrValueId, value: IrValueId) => void;
}

export interface NumberMemoryHost {
  readonly builder: IrFunctionBuilder;
  readonly resolver?: {
    readonly sealedSites?: { readonly typedArrays: TypedArrayStructs };
    readonly tableStorage?: TypedArrayStructs;
  };
  /** Reads the name of a buffer: it throws before the declaration is evaluated. */
  readonly checkInitialized: (name: ts.Expression) => void;
  /** The typed array that is a value. */
  readonly lowerArray: (array: ts.Expression) => IrValueId;
}

/** A table has the same layout with or without specialization of the surrounding classes. */
export function tableStorage({ resolver }: NumberMemoryHost): TypedArrayStructs {
  const storage = resolver?.sealedSites?.typedArrays ?? resolver?.tableStorage;
  if (!storage) throw new Error("Missing storage for a proven typed array");
  return storage;
}

const F64 = irVal({ kind: "f64" });
const IN_BOUNDS = { inBounds: true } as const;

/**
 * Evaluates `array`. Its memory is there once the member is named: only then does the access throw for null and
 * undefined.
 */
export function reachMemory(
  array: ts.Expression,
  memory: NumberMemory,
  host: NumberMemoryHost,
): (operation: (array: IrValueId) => void) => NumberMemoryAccess {
  const { builder } = host;
  if (memory.buffer) {
    const access = bufferAccess(array, memory.buffer, host);
    return () => access;
  }
  const value = host.lowerArray(array);
  if (!memory.struct) return () => typedArrayAccess(value, memory, builder);
  const { open } = tableStorage(host);
  return (operation) =>
    typedArrayAccess(
      open(builder, value, memory, () => operation(value)),
      memory,
      builder,
    );
}

/** The same for the access of a member by its `name`. */
export function accessMemory(
  array: ts.Expression,
  memory: NumberMemory,
  name: string,
  host: NumberMemoryHost,
): NumberMemoryAccess {
  const { builder } = host;
  const key = () => builder.emitBox(builder.emitStringConst(name), irDynamic(JS_TAG_IDS.String));
  return reachMemory(array, memory, host)((value) => void builder.emitDynMemberGet(value, key()));
}

function bufferAccess(array: ts.Expression, buffer: IrNumberBuffer, host: NumberMemoryHost): NumberMemoryAccess {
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

/** An integer has the element's sign, but that a `uint32` is the i32 with its bits. */
export function loadStored(
  elements: NumberMemoryAccess,
  place: IrValueId,
  { element }: NumberMemory,
  builder: IrFunctionBuilder,
): IrValueId {
  const value = elements.get(place);
  const { signBits } = BUFFER_LAYOUTS[element];
  if (signBits === undefined) return value;
  const shifted = builder.emitBinary("js.shl", value, i32(builder, signBits), I32);
  return builder.emitBinary("js.shr_s", shifted, i32(builder, signBits), I32);
}

/** The element as a JavaScript number, an f64. */
export function loadNumber(
  elements: NumberMemoryAccess,
  place: IrValueId,
  memory: NumberMemory,
  builder: IrFunctionBuilder,
): IrValueId {
  const value = loadStored(elements, place, memory, builder);
  if (!holdsIntegers(memory)) return value;
  if (memory.element === "uint32") return builder.emitBinary("js.shr_u", value, i32(builder, 0), F64);
  return builder.emitUnary("f64.convert_i32_s", value, F64);
}
