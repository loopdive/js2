// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9529) The one call to the graphics library, and how operands and answers pass through the shared memory. */
import { Utf8Decoder, utf8Bytes } from "../encoding/utf8.js";
import { BYTES, BYTES_SIZE, __js2b_load_word, __js2b_store_word, loadWord, storeBytes } from "../system/memory.js";

/** The compiler puts the host's function in place of calls of this (`system-calls.ts`). */
export function __js2b_webgpu(operation: number, _address: number, _length: number): number {
  return operation;
}

/** The numbers of the operations; the compiler writes them (`webgpu-abi.ts`). */
declare const OPERATIONS: Readonly<Record<string, number>>;

const WORD = 4;

let used = 0;
/** The host has a part of the operands already. */
let isPartSent = false;

function room(size: number): number {
  if (used + size > BYTES_SIZE) {
    __js2b_webgpu(OPERATIONS.more!, BYTES, used);
    isPartSent = true;
    used = 0;
  }
  const address = BYTES + used;
  used += size;
  return address;
}

/** Begins the operands of an operation; those of one that threw an error before it ran are gone. */
export function begin(first: number): void {
  if (isPartSent) __js2b_webgpu(OPERATIONS.more!, BYTES, 0);
  isPartSent = false;
  used = 0;
  putWord(first);
}

export function putWord(value: number): void {
  __js2b_store_word(room(WORD), value);
}
/** A size or an offset, 64 bits wide. */
export function putSize(value: number): void {
  putWord(value % 2 ** 32);
  putWord(Math.floor(value / 2 ** 32));
}
export function putBytes(bytes: Uint8Array): void {
  // In words, which start at a multiple of 4 in their buffer, and through an array made here: its reads are the fast ones.
  const { buffer, byteOffset, length } = bytes.byteOffset % WORD === 0 ? bytes : bytes.slice();
  const whole = length - (length % WORD);
  const words = new Uint32Array(Math.min(BYTES_SIZE, whole) / WORD);
  for (let from = 0; from < whole; from += BYTES_SIZE) {
    const part = Math.min(BYTES_SIZE, whole - from) / WORD;
    words.set(new Uint32Array(buffer, byteOffset + from, part));
    const address = room(part * WORD);
    for (let index = 0; index < part; index++) __js2b_store_word(address + index * WORD, words[index]!);
  }
  storeBytes(room(length - whole), bytes, whole, length - whole);
}
export function putNumber(value: number): void {
  putBytes(new Uint8Array(new Float64Array([value]).buffer));
}
export function putText(text: string): void {
  const bytes = utf8Bytes(text);
  putWord(bytes.length);
  putBytes(bytes);
}

/** Runs an operation on what was put since {@link begin}. */
export function perform(operation: string): number {
  const length = used;
  used = 0;
  isPartSent = false;
  return __js2b_webgpu(OPERATIONS[operation]!, BYTES, length);
}

/** The next bytes of the answer. */
export function takeBytes(length: number): Uint8Array {
  const words = new Uint32Array(Math.ceil(length / WORD));
  for (let from = 0; from < words.length; from += BYTES_SIZE / WORD) {
    const part = Math.min(BYTES_SIZE / WORD, words.length - from);
    __js2b_webgpu(OPERATIONS.receive!, BYTES, Math.min(BYTES_SIZE, length - from * WORD));
    for (let index = 0; index < part; index++) words[from + index] = __js2b_load_word(BYTES + index * WORD);
  }
  return new Uint8Array(words.buffer, 0, length);
}
export function takeWord(): number {
  __js2b_webgpu(OPERATIONS.receive!, BYTES, WORD);
  return loadWord(BYTES);
}
export function takeSize(): number {
  const low = takeWord();
  return takeWord() * 2 ** 32 + low;
}
export function takeText(): string {
  const decoder = new Utf8Decoder();
  return decoder.write(takeBytes(takeWord())) + decoder.end();
}
