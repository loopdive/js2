// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9529) What the functions of WebGPU take and refuse. */

export interface Labeled {
  readonly label?: string;
}

/** An error for what WebGPU has and native programs have not: they calculate, and show nothing. */
export const refuse = (what: string): never => {
  throw new Error(`WebGPU in native programs is for calculations and has no ${what}`);
};

/** `value` as the whole number that an operand of `bits` bits takes, or `usual` where there is none. */
export function whole(value: unknown, what: string, usual?: number, bits: 32 | 64 = 32): number {
  if (value === undefined && usual !== undefined) return usual;
  const number = Math.trunc(Number(value));
  const most = bits === 32 ? 0xffffffff : Number.MAX_SAFE_INTEGER;
  if (!(number >= 0 && number <= most)) throw new TypeError(`${what} must be a whole number from 0 to ${most}`);
  return number;
}
export const size = (value: unknown, what: string, usual?: number): number => whole(value, what, usual, 64);

/** `value`, which must be a `Kind`. */
export function needs<T>(value: unknown, Kind: abstract new (...args: never[]) => T, what: string): T {
  if (value instanceof Kind) return value;
  throw new TypeError(`${what} is of a wrong kind`);
}

/** The bytes of a view, of a part of it counted in its elements, or of a buffer. */
export function bytesOf(data: ArrayBuffer | ArrayBufferView, offset?: number, count?: number): Uint8Array {
  const isView = ArrayBuffer.isView(data);
  if (!isView && !(data instanceof ArrayBuffer) && !((data as unknown) instanceof SharedArrayBuffer))
    throw new TypeError("the data must be an ArrayBuffer or a view of one");
  const elementSize = (isView && (data as Uint8Array).BYTES_PER_ELEMENT) || 1;
  const from = size(offset, "the data's offset", 0) * elementSize;
  const length = count === undefined ? data.byteLength - from : size(count, "the data's size") * elementSize;
  if (length < 0 || from + length > data.byteLength || length % 4 !== 0)
    throw operationError("the part to write must be inside the data and a multiple of 4 bytes long");
  return isView
    ? new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset + from, length)
    : new Uint8Array(data, from, length);
}

export const operationError = (message: string): Error => {
  const error = new Error(message);
  error.name = "OperationError";
  return error;
};
