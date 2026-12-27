// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9059) The two passive data segments that the start function makes the objects from: what `object-loader.ts` reads
// one number after the other, and the numbers of arrays, which an engine copies at once.

import type { ValType } from "../../../wasm/model/instructions.js";

const NUMBER_SIZE: Partial<Record<ValType["kind"], number>> = { i8: 1, i16: 2, i32: 4, i64: 8, f64: 8 };

/** Bytes in a buffer that grows. `WasmEncoder` has one too, but a backend cannot depend on the emitter. */
class Bytes {
  #view = new DataView(new ArrayBuffer(1 << 12));
  length = 0;

  /** Room for `size` more bytes, at the returned offset. */
  add(size: number): { view: DataView; at: number } {
    const at = this.length;
    this.length += size;
    if (this.length > this.#view.byteLength) {
      const grown = new Uint8Array(Math.max(this.length, this.#view.byteLength * 2));
      grown.set(new Uint8Array(this.#view.buffer));
      this.#view = new DataView(grown.buffer);
    }
    return { view: this.#view, at };
  }
  bytes(): Uint8Array {
    return new Uint8Array(this.#view.buffer, 0, this.length);
  }
}

export class ObjectStream {
  readonly #stream = new Bytes();
  readonly #arrays = new Bytes();

  /** A signed 32-bit integer as LEB128. */
  int(value: number): void {
    let rest = value | 0;
    for (;;) {
      const low = rest & 0x7f;
      rest >>= 7;
      const isLast = rest === (low & 0x40 ? -1 : 0);
      const { view, at } = this.#stream.add(1);
      view.setUint8(at, isLast ? low : low | 0x80);
      if (isLast) return;
    }
  }

  /** A value of 64 bits: the high half, then the low one. */
  long(value: bigint): void {
    this.int(Number(BigInt.asIntN(32, value >> 32n)));
    this.int(Number(BigInt.asIntN(32, value)));
  }

  /** Writes the offset and length of the numbers, which go to the other segment. */
  numbers(type: ValType, values: readonly (number | bigint)[]): void {
    this.int(this.array(type, values));
    this.int(values.length);
  }

  /** The offset of the numbers in the segment for arrays. An f64 is given as its bits. */
  array({ kind }: ValType, values: readonly (number | bigint)[]): number {
    const size = NUMBER_SIZE[kind]!;
    const { view, at } = this.#arrays.add(values.length * size);
    values.forEach((value, index) => {
      const offset = at + index * size;
      if (typeof value === "bigint") view.setBigInt64(offset, value, true);
      else if (size === 4) view.setInt32(offset, value, true);
      else if (size === 2) view.setInt16(offset, value, true);
      else view.setInt8(offset, value);
    });
    return at;
  }

  segments(): { readonly stream: Uint8Array; readonly arrays: Uint8Array } {
    return { stream: this.#stream.bytes(), arrays: this.#arrays.bytes() };
  }
}
