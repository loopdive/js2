// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9908) Room for columns of 32-bit words, laid out as a core in another language and other threads can read them.
 * Whoever keeps a view keeps its buffer; one that nobody has a view of any more goes with the garbage.
 */

/** Every column starts at a multiple of 16 bytes, as wide as a vector. */
const ALIGNED_WORDS = 4;
/** Small enough that a function that stays does not hold much, and large enough that a new buffer is rare. */
const BUFFER_WORDS = 1 << 16;

/** What a column starts as. */
export const NO_WORDS = new Int32Array(0);

/** Rounds up to where the next column can start. */
const aligned = (words: number): number => Math.ceil(words / ALIGNED_WORDS) * ALIGNED_WORDS;

/**
 * The only place that knows what kind of memory it is. A `SharedArrayBuffer` is as fast, but V8 does not count it when it
 * decides whether to collect garbage: 1,200 dropped buffers of 2 MB took 2.4 GB instead of 71 MB. So whoever hands
 * columns to another thread has to give their buffers back by hand, and until then this is ordinary memory.
 */
const newBuffer = (words: number): ArrayBuffer => new ArrayBuffer(words * 4);

let buffer = newBuffer(0);
let used = 0;

/** Room for `count` words, all zero. */
export function claimWords(count: number): Int32Array {
  if (count === 0) return NO_WORDS;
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

/** The same columns, moved to twice the room as often as it takes for `rows` rows. */
export function withRoomFor<Columns extends readonly [Int32Array, ...Int32Array[]]>(
  columns: readonly [...Columns],
  rows: number,
): Columns {
  let room = columns[0]!.length;
  if (rows <= room) return columns as unknown as Columns;
  while (room < rows) room *= 2;
  return withRows<Columns>(columns, room);
}
