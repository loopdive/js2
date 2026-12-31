// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Reads the header of gzip (RFC 1952 §2.3), of which nothing but its end and its check counts. */
import type { BitReader } from "./bit-reader.js";
import { crc32 } from "./checksums.js";
import { DEFLATED, GZIP_MAGIC } from "./containers.js";
import { DataError } from "./data-error.js";

const [HAS_CHECK, HAS_EXTRA, HAS_NAME, HAS_COMMENT, UNKNOWN] = [2, 4, 8, 16, 0xe0];

/** Takes a byte and says what takes the next; undefined behind the last. */
type Field = (byte: number) => Field | undefined;
type Then = () => Field | undefined;

const skip = (count: number, then: Then): Field | undefined => (count === 0 ? then() : () => skip(count - 1, then));
const text = (then: Then): Field => {
  const next: Field = (byte) => (byte === 0 ? then() : next);
  return next;
};

export class GzipHeader {
  #flags = 0;
  #check = crc32(0, Uint8Array.from(GZIP_MAGIC));
  #field: Field | undefined;

  constructor() {
    const comment: Then = () => (this.#has(HAS_COMMENT) ? text(() => undefined) : undefined);
    const name: Then = () => (this.#has(HAS_NAME) ? text(comment) : comment());
    const extra: Then = () => (this.#has(HAS_EXTRA) ? (low) => (high) => skip(low | (high << 8), name) : name());
    // zlib looks at both once it has both; behind them are the time, the effort and the system.
    this.#field = (method) => (flags) => {
      if (method !== DEFLATED) throw new DataError("unknown compression method");
      if (flags & UNKNOWN) throw new DataError("unknown header flags set");
      this.#flags = flags;
      return skip(6, extra);
    };
  }

  #has(flag: number): boolean {
    return (this.#flags & flag) !== 0;
  }

  /** Whether the header, whose magic bytes are read already, is read to its end. */
  read(bits: BitReader): boolean {
    while (this.#field) {
      if (!bits.has(8)) return false;
      const byte = bits.take(8);
      this.#check = crc32(this.#check, Uint8Array.of(byte));
      this.#field = this.#field(byte);
    }
    if (!this.#has(HAS_CHECK)) return true;
    if (!bits.has(16)) return false;
    if (bits.take(16) !== (this.#check & 0xffff)) throw new DataError("header crc mismatch");
    return true;
  }
}
