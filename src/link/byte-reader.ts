// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Reads the primitive encodings of a Wasm binary. */

import { TYPE } from "../emit/opcodes.js";

const EXNREF = 0x69;

/** Value types that take one byte. Types that name another type (`ref null 3`) are not among them. */
const VALUE_TYPES: ReadonlySet<number> = new Set([
  TYPE.i32,
  TYPE.i64,
  TYPE.f32,
  TYPE.f64,
  TYPE.v128,
  TYPE.funcref,
  TYPE.externref,
  EXNREF,
]);

export interface Limits {
  min: number;
  max?: number;
  shared?: true;
}

export class ByteReader {
  public pos: number;
  public readonly data: Uint8Array;
  constructor(data: Uint8Array, offset = 0) {
    this.data = data;
    this.pos = offset;
  }

  get remaining(): number {
    return this.data.length - this.pos;
  }

  byte(): number {
    if (this.pos >= this.data.length) {
      throw new Error(`Unexpected end of data at offset ${this.pos}`);
    }
    return this.data[this.pos++]!;
  }

  bytes(n: number): Uint8Array {
    if (this.pos + n > this.data.length) {
      throw new Error(`Unexpected end of data: need ${n} bytes at offset ${this.pos}`);
    }
    const slice = this.data.slice(this.pos, this.pos + n);
    this.pos += n;
    return slice;
  }

  /** The bytes of one LEB128 number of any size and sign. */
  leb(): Uint8Array {
    const start = this.pos;
    while (this.byte() & 0x80) {
      // continuation byte
    }
    return this.data.slice(start, this.pos);
  }

  /** Read unsigned LEB128. Longer or larger numbers are no valid Wasm. */
  u32(): number {
    let result = 0;
    let shift = 0;
    let b: number;
    do {
      b = this.byte();
      if (shift === 28 && b > 0x0f) throw new Error(`Number of more than 32 bits at offset ${this.pos}`);
      result |= (b & 0x7f) << shift;
      shift += 7;
    } while (b & 0x80);
    return result >>> 0;
  }

  /** Read signed LEB128 (32-bit) */
  i32(): number {
    let result = 0;
    let shift = 0;
    let b: number;
    do {
      b = this.byte();
      result |= (b & 0x7f) << shift;
      shift += 7;
    } while (b & 0x80);
    if (shift < 32 && (b & 0x40) !== 0) {
      result |= -(1 << shift);
    }
    return result;
  }

  /** Read UTF-8 name (length-prefixed) */
  name(): string {
    const len = this.u32();
    const bytes = this.bytes(len);
    // Two names that differ must stay different: by default a leading byte order mark is dropped.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  }

  valueType(): number {
    const type = this.byte();
    if (!VALUE_TYPES.has(type)) throw new Error(`Unsupported value type 0x${type.toString(16)}`);
    return type;
  }

  /** Limits of a table or a 32-bit memory. */
  limits(memory = false): Limits {
    const flags = this.u32();
    if (flags === 3 && memory) return { min: this.u32(), max: this.u32(), shared: true };
    if (flags > 1) throw new Error(`Unsupported limits 0x${flags.toString(16)}`);
    const min = this.u32();
    return flags === 1 ? { min, max: this.u32() } : { min };
  }
}
