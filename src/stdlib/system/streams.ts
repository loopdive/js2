// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) Reads and writes the bytes of an open file: a file, a pipe or a terminal, by its descriptor. */
import {
  BYTES,
  BYTES_SIZE,
  ERROR,
  WORDS,
  __js2b_load_bytes,
  __js2b_load_word,
  __js2b_store_bytes,
  check,
  loadBytes,
  refusal,
  storeNumber,
} from "./memory.js";

function __js2b_fd_read(descriptor: number, _vectors: number, _count: number, _size: number): number {
  return descriptor;
}
function __js2b_fd_write(descriptor: number, _vectors: number, _count: number, _size: number): number {
  return descriptor;
}
function __js2b_poll_oneoff(subscriptions: number, _events: number, _count: number, _size: number): number {
  return subscriptions;
}

export const [VECTOR, SIZE, SUBSCRIPTIONS, EVENTS] = [WORDS, WORDS + 8, WORDS + 16, WORDS + 112];
const CLOCK = 0;

/** Names the front of the shared bytes to a call of the host. */
export function shareBytes(length: number): void {
  storeNumber(VECTOR, BYTES);
  storeNumber(VECTOR + 4, length);
}
export const READ = 1;
export const WRITE = 2;

function subscribe(index: number, kind: number): number {
  const at = SUBSCRIPTIONS + 48 * index;
  storeNumber(at, index, 8);
  storeNumber(at + 8, kind);
  return at + 16;
}

/** Waits until the descriptor is ready for `kind`, but for no longer than so many milliseconds; answers whether it is. */
export function waitFor(descriptor: number, kind: number, milliseconds = Infinity): boolean {
  storeNumber(subscribe(0, kind), descriptor);
  const limited = milliseconds !== Infinity;
  if (limited) {
    const clock = subscribe(1, CLOCK);
    // The monotonic clock; a time from now on.
    storeNumber(clock, 1, 8);
    storeNumber(clock + 8, milliseconds * 1e6, 8);
    storeNumber(clock + 16, 0, 8);
    storeNumber(clock + 24, 0, 8);
  }
  // A host that cannot wait for this descriptor lets the call itself decide.
  if (__js2b_poll_oneoff(SUBSCRIPTIONS, EVENTS, limited ? 2 : 1, SIZE) !== 0) return true;
  const count = __js2b_load_word(SIZE);
  for (let index = 0; index < count; index++) if (__js2b_load_word(EVENTS + 32 * index) === 0) return true;
  return false;
}

/** The bytes that a view shows, whatever its elements are. */
export function bytesOf(view: ArrayBufferView): Uint8Array {
  if (!ArrayBuffer.isView(view))
    throw refusal('The "data" argument must be of type string or an instance of Buffer, TypedArray, or DataView.');
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

/** Reads up to `length` bytes into the shared memory and answers how many, 0 at the end of the file. */
function receive(descriptor: number, length: number): number {
  if (length === 0) return 0;
  shareBytes(Math.min(length, BYTES_SIZE));
  let error = __js2b_fd_read(descriptor, VECTOR, 1, SIZE);
  while (error === ERROR.again) {
    waitFor(descriptor, READ);
    error = __js2b_fd_read(descriptor, VECTOR, 1, SIZE);
  }
  check(error, "read");
  return __js2b_load_word(SIZE);
}

/** Up to `length` bytes, none at the end of the file. */
export const readBytes = (descriptor: number, length: number): Uint8Array<ArrayBuffer> =>
  loadBytes(BYTES, receive(descriptor, length));

/** The same in the front of an array; answers how many. */
export function readInto(descriptor: number, bytes: Uint8Array): number {
  return __js2b_load_bytes(bytes, 0, BYTES, receive(descriptor, bytes.length));
}

/** Writes all of the bytes, waiting where the reader of a pipe is slow. */
export function writeBytes(descriptor: number, bytes: Uint8Array): void {
  let from = 0;
  let length = 0;
  do {
    length = __js2b_store_bytes(bytes, from, BYTES, BYTES_SIZE);
    if (length === 0 && from > 0) return;
    shareBytes(length);
    const error = __js2b_fd_write(descriptor, VECTOR, 1, SIZE);
    if (error === ERROR.again) waitFor(descriptor, WRITE);
    else {
      check(error, "write");
      from += __js2b_load_word(SIZE);
    }
  } while (length > 0);
}
