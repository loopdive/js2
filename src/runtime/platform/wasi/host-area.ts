// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8920) The memory a program shares with its WASI host: the words the calls pass and the bytes on their way out.
 * Linear memory keeps null and the block of a host call's region below it, and its objects behind it.
 */
const START = 16;
const WORDS_END = START + 16;
/** A chunk of output: more in one call saves no measurable time, less costs calls. */
const CHUNK_BYTES = 1 << 12;

export const HOST_AREA = {
  start: START,
  /** The `iovec` of the one buffer a call writes: its address, then its length. */
  vector: START,
  /** Where a call leaves its one answer, up to 8 bytes. */
  word: START + 8,
  bytes: WORDS_END,
  bytesEnd: WORDS_END + CHUNK_BYTES,
  end: WORDS_END + CHUNK_BYTES,
} as const;
