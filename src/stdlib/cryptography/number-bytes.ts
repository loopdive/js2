// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Numbers as bytes, the highest first or last. */

/** How many bits a positive number has. */
export const bitsOf = (number: bigint): number => number.toString(2).length;

/** The bytes that stand for the letters of a text in ASCII. */
export const bytesOfText = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(text, (letter) => letter.charCodeAt(0));

/** One letter for each byte. */
export function textOfLatin1(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return text;
}

export function numberOfBytes(bytes: Uint8Array): bigint {
  let digits = "0x0";
  for (const byte of bytes) digits += byte.toString(16).padStart(2, "0");
  return BigInt(digits);
}

/** The lowest `length` bytes of `number`; without a length as many as it has, one for zero. */
export function bytesOfNumber(number: bigint, length?: number): Uint8Array<ArrayBuffer> {
  const digits = number.toString(16);
  const bytes = new Uint8Array(length ?? Math.ceil(digits.length / 2));
  for (let end = digits.length, at = bytes.length - 1; end > 0 && at >= 0; end -= 2, at--)
    bytes[at] = parseInt(digits.slice(Math.max(0, end - 2), end), 16);
  return bytes;
}

export const numberOfReversed = (bytes: Uint8Array): bigint => numberOfBytes(new Uint8Array(bytes).reverse());

export const reversedBytes = (number: bigint, length: number): Uint8Array<ArrayBuffer> =>
  bytesOfNumber(number, length).reverse();
