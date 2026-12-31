// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Numbers and lists of bytes with their length in front, as TLS writes them. */
import { together } from "../cryptography/blocks.js";
import { TlsFailure } from "./failures.js";
import { ALERT } from "./numbers.js";

const cutShort = (): TlsFailure => new TlsFailure(ALERT.decodeError, "length mismatch");

export class WireReader {
  readonly #bytes: Uint8Array;
  #at = 0;
  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
  }
  get isAtEnd(): boolean {
    return this.#at === this.#bytes.length;
  }
  end(): void {
    if (!this.isAtEnd) throw cutShort();
  }
  bytes(length: number): Uint8Array {
    const start = this.#at;
    if (start + length > this.#bytes.length) throw cutShort();
    this.#at = start + length;
    return this.#bytes.subarray(start, this.#at);
  }
  /** Of `size` bytes, the highest first. */
  number(size: number): number {
    return this.bytes(size).reduce((sum, byte) => sum * 256 + byte, 0);
  }
  /** Bytes behind their length, itself a number of `size` bytes. */
  vector(size: number): Uint8Array {
    return this.bytes(this.number(size));
  }
  inside(size: number): WireReader {
    return new WireReader(this.vector(size));
  }
  /** Everything up to the end, one part after the other. */
  all<Part>(read: (reader: WireReader) => Part): Part[] {
    const parts: Part[] = [];
    while (!this.isAtEnd) parts.push(read(this));
    return parts;
  }
}

export function number(value: number, size: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size);
  for (let index = size - 1, rest = value; index >= 0; index--, rest = Math.floor(rest / 256))
    bytes[index] = rest % 256;
  return bytes;
}

/** The parts behind their length, a number of `size` bytes. */
export function vector(size: number, ...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  return together([number(length, size), ...parts]);
}

export const numbers = (values: readonly number[], size: number): Uint8Array[] =>
  values.map((value) => number(value, size));
