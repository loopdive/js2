// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9529) The one call to the graphics library, and how operands and answers pass through the shared memory. */
import { Utf8Decoder, utf8Bytes } from "../encoding/utf8.js";
import {
  BYTES,
  BYTES_SIZE,
  __js2b_load_bytes,
  __js2b_load_word,
  __js2b_store_bytes,
  __js2b_store_word,
} from "../../wasi/stdlib/system/memory.js";

/** The compiler puts the host's function in place of calls of this (`system-calls.ts`). */
export function __js2b_webgpu(operation: number, _address: number, _length: number): number {
  return operation;
}

/** The numbers of the operations; the compiler writes them (`webgpu-abi.ts`). */
declare const OPERATIONS: Readonly<Record<string, number>>;

const WORD = 4;

let used = 0;

function room(size: number): number {
  if (used + size > BYTES_SIZE) {
    __js2b_webgpu(OPERATIONS.more!, BYTES, used);
    used = 0;
  }
  const address = BYTES + used;
  used += size;
  return address;
}

function putWord(value: number): void {
  __js2b_store_word(room(WORD), value);
}
function putBytes(bytes: Uint8Array): void {
  for (let from = 0; from < bytes.length; from += BYTES_SIZE) {
    const part = Math.min(BYTES_SIZE, bytes.length - from);
    __js2b_store_bytes(bytes, from, room(part), part);
  }
}

/** A word, a text or bytes. */
export type Operand = number | string | Uint8Array;

/** The two words of a size or an offset, which is 64 bits wide. */
export const wide = (value: number): readonly Operand[] => [value % 2 ** 32, Math.floor(value / 2 ** 32)];

/**
 * Runs an operation. All its operands exist before the first one is written, so that code of the program that makes one,
 * such as a getter, can use WebGPU itself.
 */
export function perform(operation: string, operands: readonly Operand[] = []): number {
  used = 0;
  for (const operand of operands) {
    if (typeof operand === "number") putWord(operand);
    else if (typeof operand === "string") {
      const bytes = utf8Bytes(operand);
      putWord(bytes.length);
      putBytes(bytes);
    } else putBytes(operand);
  }
  return __js2b_webgpu(OPERATIONS[operation]!, BYTES, used);
}

/** The next bytes of the answer. */
export function takeBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let from = 0; from < length; from += BYTES_SIZE) {
    const part = Math.min(BYTES_SIZE, length - from);
    __js2b_webgpu(OPERATIONS.receive!, BYTES, part);
    __js2b_load_bytes(bytes, from, BYTES, part);
  }
  return bytes;
}
export function takeWord(): number {
  __js2b_webgpu(OPERATIONS.receive!, BYTES, WORD);
  return __js2b_load_word(BYTES);
}
export function takeSize(): number {
  const low = takeWord();
  return takeWord() * 2 ** 32 + low;
}
export function takeText(): string {
  const decoder = new Utf8Decoder();
  return decoder.write(takeBytes(takeWord())) + decoder.end();
}
