// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ByteReader } from "../link/byte-reader.js";

/** Reads what the translation needs beyond indices: whole constants, and lists. */
export class CodeReader extends ByteReader {
  peek(): number {
    return this.data[this.pos]!;
  }
  /** What lies from `start` up to `end`. */
  bytesBetween(start: number, end: number): Uint8Array {
    return this.data.subarray(start, end);
  }
  /** A signed number of up to 64 bits. */
  signed(): bigint {
    const encoded = this.leb();
    let result = 0n;
    for (let i = encoded.length - 1; i >= 0; i--) result = (result << 7n) | BigInt(encoded[i]! & 0x7f);
    return BigInt.asIntN(7 * encoded.length, result);
  }
  /** The bits of the next `length` bytes as an unsigned number. */
  littleEndian(length: number): bigint {
    return this.bytes(length).reduceRight((bits, byte) => (bits << 8n) | BigInt(byte), 0n);
  }
  /** Calls `item` as often as the count that comes first says. */
  repeat(item: (index: number) => void): void {
    const count = this.u32();
    for (let i = 0; i < count; i++) item(i);
  }
  list<T>(item: () => T): T[] {
    const result: T[] = [];
    this.repeat(() => result.push(item()));
    return result;
  }
}
