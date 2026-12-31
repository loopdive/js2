// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886) Number buffers: memory for a fixed count of numbers that a program allocates once, when it starts, and only
 * ever reads and stores by index. An instruction names it, and the backend lays it out at compile time, with the vector
 * that is its value where the program passes it on.
 */
import { asVal, type IrType, irVal, irVec } from "./types.js";

/** What an element is, named like the JavaScript array with such elements. */
export type NumberBufferElement = "int8" | "uint8" | "int16" | "uint16" | "int32" | "uint32" | "float32" | "float64";

export interface IrNumberBuffer {
  /** Unique in the program: where the array is declared or its literal stands. */
  readonly id: string;
  readonly name: string;
  readonly element: NumberBufferElement;
  readonly length: number;
  /** What the elements start with, as the element type holds it; zeros where absent. */
  readonly contents?: readonly number[];
  /**
   * (#9472) The program has a vector of these elements too (`buffer.value`), which reads and stores them unseen. (#10758)
   * A value that nothing stores to does not count.
   */
  readonly isValue?: boolean;
}

export interface BufferElementLayout {
  /** How the element lies in memory. */
  readonly storage: "i8" | "i16" | "i32" | "f32" | "f64";
  /** The `BYTES_PER_ELEMENT` of the typed array. */
  readonly bytes: number;
  /** What `buffer.get` answers and `buffer.set` takes: an integer is an i32, a `uint32` the one with its bits. */
  readonly value: "i32" | "f64";
  /** The bits above a narrow signed element, which the read leaves zero. */
  readonly signBits?: number;
}

export const BUFFER_LAYOUTS: Readonly<Record<NumberBufferElement, BufferElementLayout>> = {
  int8: { storage: "i8", bytes: 1, value: "i32", signBits: 24 },
  uint8: { storage: "i8", bytes: 1, value: "i32" },
  int16: { storage: "i16", bytes: 2, value: "i32", signBits: 16 },
  uint16: { storage: "i16", bytes: 2, value: "i32" },
  int32: { storage: "i32", bytes: 4, value: "i32" },
  uint32: { storage: "i32", bytes: 4, value: "i32" },
  float32: { storage: "f32", bytes: 4, value: "f64" },
  float64: { storage: "f64", bytes: 8, value: "f64" },
};

export const NUMBER_BUFFER_ELEMENTS = Object.keys(BUFFER_LAYOUTS) as readonly NumberBufferElement[];

/** The type of a typed array that is a value: a vector that never grows. */
export const typedArrayType = ({ element }: Pick<IrNumberBuffer, "element">): IrType =>
  irVec(irVal({ kind: BUFFER_LAYOUTS[element].storage }), true);

export function holdsIntegers({ element }: Pick<IrNumberBuffer, "element">): boolean {
  return BUFFER_LAYOUTS[element].value === "i32";
}

/** (#9091) `value` is what an element of a typed array that is a vector is outside of it: an i8 an i32, a float32 an f64. */
export function isUnpackedElement(value: IrType, element: IrType): boolean {
  const stored = asVal(element)?.kind;
  const unpacked = stored === "i8" || stored === "i16" ? "i32" : stored === "f32" ? "f64" : undefined;
  return unpacked !== undefined && asVal(value)?.kind === unpacked;
}
