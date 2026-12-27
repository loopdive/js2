// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9908) Room for columns of 32-bit words, which several threads and a core in another language can read. Whoever keeps
 * a view keeps its buffer; one that nobody has a view of any more goes with the garbage.
 */

/** Every column starts at a multiple of 16 bytes, as wide as a vector. */
const ALIGNED_WORDS = 4;
/** Small enough that a few functions that stay do not hold much, and large enough that a new buffer is rare. */
const BUFFER_WORDS = 1 << 19;

/** Rounds up to where the next column can start. */
const aligned = (words: number): number => Math.ceil(words / ALIGNED_WORDS) * ALIGNED_WORDS;

/** The only place that knows what kind of memory it is. A page that is not isolated has no shared one. */
const newBuffer = (words: number): ArrayBufferLike =>
  new (typeof SharedArrayBuffer === "undefined" ? ArrayBuffer : SharedArrayBuffer)(words * 4);

let buffer = newBuffer(0);
let used = 0;

/** Room for `count` words, all zero. */
export function claimWords(count: number): Int32Array {
  const words = aligned(count);
  if (words > BUFFER_WORDS) return new Int32Array(newBuffer(words), 0, count);
  if (used + words > buffer.byteLength / 4) {
    buffer = newBuffer(BUFFER_WORDS);
    used = 0;
  }
  const room = new Int32Array(buffer, used * 4, count);
  used += words;
  return room;
}

/** The same columns with room for `rows` rows each, side by side. */
export function withRows<Columns extends readonly Int32Array[]>(columns: readonly [...Columns], rows: number): Columns {
  const stride = aligned(rows);
  const room = claimWords(stride * columns.length);
  return columns.map((column, index) => {
    const moved = room.subarray(index * stride, index * stride + rows);
    moved.set(column);
    return moved;
  }) as readonly Int32Array[] as Columns;
}
