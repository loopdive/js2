// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * How a library function writes a text (#8884): the operations on the buffer of its code units, whose bodies are the
 * backend's (`native-library-rows.ts`), and the writers that several functions share.
 */
import { INT32, TEXT, TEXT_BUFFER, type LibraryFunction, type TextOperation } from "./library-function.js";

/** The unit of a text of one character, for a source to name. */
export const code = (text: string): number => text.charCodeAt(0);

/** A buffer of `length` units, all 0. */
export const TEXT_NEW: TextOperation = {
  name: "Text_new",
  operation: "new",
  params: [INT32],
  result: TEXT_BUFFER,
};

/** The unit at `index`. */
export const TEXT_GET: TextOperation = {
  name: "Text_get",
  operation: "get",
  params: [TEXT_BUFFER, INT32],
  result: INT32,
};

/** Stores the 16-bit `unit` at `index`. */
export const TEXT_SET: TextOperation = {
  name: "Text_set",
  operation: "set",
  params: [TEXT_BUFFER, INT32, INT32],
  result: null,
};

/** Stores `count` units of the third operand from `from` on in the first at `start`. */
export const TEXT_COPY: TextOperation = {
  name: "Text_copy",
  operation: "copy",
  params: [TEXT_BUFFER, INT32, TEXT_BUFFER, INT32, INT32],
  result: null,
};

/** The text of `length` units of the buffer from `start` on. It keeps the buffer: nothing may be stored in it afterwards. */
export const TEXT_OF: TextOperation = {
  name: "Text_of",
  operation: "of",
  params: [INT32, INT32, TEXT_BUFFER],
  result: TEXT,
};

/** Stores the last `count` decimal digits of the integer `value` (0 to 2^31 - 1) from `start` on; answers where they end. */
export const TEXT_DIGITS: LibraryFunction = {
  name: "Text_digits",
  params: [TEXT_BUFFER, INT32, INT32, INT32],
  result: INT32,
  callees: [TEXT_SET],
  source: `
export function Text_digits(buffer: unknown, start: number, value: number, count: number): number {
  let left = count | 0;
  const last = (start - 1) | 0;
  let rest = value | 0;
  while (left > 0) {
    const next = (rest / 10) | 0;
    Text_set(buffer, (last + left) | 0, (${code("0")} + rest - next * 10) | 0);
    rest = next;
    left = (left - 1) | 0;
  }
  return start + count;
}
`,
};

/** Stores the digits of the integer `value` (0 to 2^31 - 1) without a leading zero from `start` on; answers where they end. */
export const TEXT_NUMBER: LibraryFunction = {
  name: "Text_number",
  params: [TEXT_BUFFER, INT32, INT32],
  result: INT32,
  callees: [TEXT_DIGITS],
  source: `
export function Text_number(buffer: unknown, start: number, value: number): number {
  let count = 1;
  let rest = (value / 10) | 0;
  while (rest > 0) {
    count = (count + 1) | 0;
    rest = (rest / 10) | 0;
  }
  return Text_digits(buffer, start, value, count);
}
`,
};

/** Stores the two digits of `value`, 0 to 99, at `start`. */
export const TEXT_TWO_DIGITS: LibraryFunction = {
  name: "Text_twoDigits",
  params: [TEXT_BUFFER, INT32, INT32],
  result: null,
  callees: [TEXT_SET],
  source: `
export function Text_twoDigits(buffer: unknown, start: number, value: number): void {
  const tens = (value / 10) | 0;
  Text_set(buffer, start, tens + ${code("0")});
  Text_set(buffer, start + 1, value - tens * 10 + ${code("0")});
}
`,
};

/** Stores the four digits of `value`, 0 to 9999, from `start` on; answers where they end. */
export const TEXT_FOUR_DIGITS: LibraryFunction = {
  name: "Text_fourDigits",
  params: [TEXT_BUFFER, INT32, INT32],
  result: INT32,
  callees: [TEXT_TWO_DIGITS],
  source: `
export function Text_fourDigits(buffer: unknown, start: number, value: number): number {
  const high = (value / 100) | 0;
  Text_twoDigits(buffer, start, high);
  Text_twoDigits(buffer, start + 2, value - high * 100);
  return start + 4;
}
`,
};
