// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886) Number buffers: memory for a fixed count of numbers that a program allocates once, when it starts, and only
 * ever reads and stores by index. The buffer is no value: an instruction names it, and the backend lays it out at
 * compile time.
 */

/** What an element is, named like the JavaScript array with such elements. */
export type NumberBufferElement = "int8" | "uint8" | "int16" | "uint16" | "int32" | "uint32" | "float32" | "float64";

export interface IrNumberBuffer {
  /** One per program: its declaration's place. */
  readonly id: string;
  readonly name: string;
  readonly element: NumberBufferElement;
  readonly length: number;
  /** What the elements start with, as the element type holds it; zeros where absent. */
  readonly contents?: readonly number[];
}

/** How the elements lie in memory. */
export const BUFFER_STORAGE = {
  int8: "i8",
  uint8: "i8",
  int16: "i16",
  uint16: "i16",
  int32: "i32",
  uint32: "i32",
  float32: "f32",
  float64: "f64",
} as const satisfies Record<NumberBufferElement, string>;

/** Its elements are integers: read and stored as an i32, the others as an f64. */
export function holdsIntegers(element: NumberBufferElement): boolean {
  return BUFFER_STORAGE[element].startsWith("i");
}
