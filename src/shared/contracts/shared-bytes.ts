// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10122) The memory that the programs of an agent cluster (ECMA-262 §9.8) share: the bytes of their SharedArrayBuffers and
 * the list of who waits for them (§25.4.1). A module of its own holds the code for it. Each thread has an instance of that
 * module on the one memory, and its program imports the functions below. They take and give plain numbers.
 */

/** The module that a program imports them from, and what that one imports the memory as. */
export const SHARED_BYTES_IMPORT = "js2:shared-bytes";
export const SHARED_BYTES_MEMORY = "memory";
export const SHARED_BYTES_CAPABILITY = "shared-bytes";
/** The most pages the memory can have. Every import of it says the same number. */
export const SHARED_BYTES_PAGES = 32_768;

type Kind = "i32" | "i64" | "f64";
interface Signature {
  readonly params: readonly Kind[];
  readonly results: readonly [Kind] | readonly [];
}

/**
 * A block is named by the address of its first byte, a waiter by the address of its record. `size` is that of an element, 1,
 * 2, 4 or 8, at an address that is a multiple of it. Whoever else touches the element sees all of it or nothing.
 */
export const SHARED_BYTES = {
  /** `(byteLength, maxByteLength) -> block`: zeroes; 0 where there is no room. */
  allocate: { params: ["i32", "i32"], results: ["i32"] },
  /** `(block)`: nobody uses it any more, so a later one may lie there. */
  release: { params: ["i32"], results: [] },
  /** `(block) -> byteLength`, which another program may just have changed. */
  byteLength: { params: ["i32"], results: ["i32"] },
  maxByteLength: { params: ["i32"], results: ["i32"] },
  /** `(block, byteLength) -> grown`: 0 where the block is longer already or cannot be so long. */
  grow: { params: ["i32", "i32"], results: ["i32"] },
  /** `(address, size) -> bits`, the others 0. */
  read: { params: ["i32", "i32"], results: ["i64"] },
  /** `(address, size, bits)`. */
  write: { params: ["i32", "i32", "i64"], results: [] },
  /** `(to, from, count)`: bytes, as they were before. Whoever else touches them may see any of the changes first. */
  copy: { params: ["i32", "i32", "i32"], results: [] },
  /** `(address, size, expected, replacement) -> bits` that were there. It writes where those are the expected ones. */
  exchange: { params: ["i32", "i32", "i64", "i64"], results: ["i64"] },
  /**
   * `(address, size, expected) -> waiter`, the last one in the list; 0 where the element is not as expected. Nobody can come
   * between the comparison and the list. Each waiter has to be {@link SHARED_BYTES.leave}d.
   */
  enlist: { params: ["i32", "i32", "i64"], results: ["i32"] },
  /** `(address, most) -> woken`: takes the first waiters for the address out of the list. */
  notify: { params: ["i32", "f64"], results: ["i32"] },
  /** `(waiter) -> woken`, or 0 as long as it is in the list. */
  isWoken: { params: ["i32"], results: ["i32"] },
  /** `(waiter) -> woken`: takes it out of the list if it still is there, and forgets it. */
  leave: { params: ["i32"], results: ["i32"] },
  /** `(thread)`: this instance is that of the thread with that record, a block of zeroes. Before any other call. */
  begin: { params: ["i32"], results: [] },
  /** `(thread)`: takes its waiters out of the list. The thread stops at its next call of a function that changes a list. */
  stop: { params: ["i32"], results: [] },
  /** `() -> mail`: a number that changes whenever one of the waiters of this instance is woken. */
  mail: { params: [], results: ["i32"] },
  /** `(mail, milliseconds)`: sleeps until there is other mail, or for that time at most. */
  sleep: { params: ["i32", "f64"], results: [] },
} as const satisfies Record<string, Signature>;
export type SharedBytesFunction = keyof typeof SHARED_BYTES;

/** The name that a program's function for one of them ends with, until the finished program imports it. */
export const sharedBytesStub = (name: SharedBytesFunction): string => `shared-bytes:${name}`;
