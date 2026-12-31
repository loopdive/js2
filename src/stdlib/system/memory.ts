// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) The memory that the library of `process` and `node:fs` shares with a WASI host, and the errors of its calls. */

/** The compiler puts the host's functions in place of calls of these (`system-calls.ts`). */
export function __js2b_load(address: number): number {
  return address;
}
export function __js2b_store(address: number, _byte: number): number {
  return address;
}
export function __js2b_load_word(address: number): number {
  return address;
}
export function __js2b_store_word(address: number, _word: number): number {
  return address;
}
export function __js2b_load_bytes(_array: Uint8Array, _from: number, _address: number, count: number): number {
  return count;
}
export function __js2b_store_bytes(_array: Uint8Array, _from: number, _address: number, count: number): number {
  return count;
}

/** The compiler lowers calls of these (`TEXT_CALLS` of value-bridge-abi.ts): a text that is filled unit by unit. */
function __js2b_new_text(_length: number): string {
  return "";
}
function __js2b_put_unit(_text: string, _index: number, _unit: number): void {}
function __js2b_unit_at(_text: string, index: number): number {
  return index;
}

/** Where the shared memory is, and its bytes; the compiler writes the numbers. */
declare const SHARED: number;
declare const SHARED_SIZE: number;

/** Results and structures of a call, in front of its bytes. */
export const WORDS = SHARED;
export const BYTES = SHARED + 256;
export const BYTES_SIZE = SHARED_SIZE - 256;

const WORD_VALUES = 2 ** 32;
/** Stores a whole number that is not negative in four bytes, or in eight. */
export function storeNumber(address: number, value: number, size: 4 | 8 = 4): void {
  __js2b_store_word(address, value % WORD_VALUES);
  if (size === 8) __js2b_store_word(address + 4, Math.floor(value / WORD_VALUES));
}

export const loadBytes = (address: number, length: number): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(length);
  __js2b_load_bytes(bytes, 0, address, length);
  return bytes;
};

/** In the order of `loadBytes`, a part of an array: only a Uint8Array has the bytes that the host gets. */
export const storeBytes = (address: number, bytes: Uint8Array, from: number, length: number): number =>
  __js2b_store_bytes(bytes, from, address, length);

/*
 * Texts with one character for each byte, without an array between, for a host that sends text. The library is compiled
 * without its types: `| 0` and `"" +` say what the parameters are, so that nothing in the loops is looked up.
 */
export function loadText(address: number, length: number): string {
  const [start, count] = [address | 0, length | 0];
  const text = __js2b_new_text(count);
  for (let index = 0; index < count; index++) __js2b_put_unit(text, index, __js2b_load(start + index));
  return text;
}

/** In the order of `storeBytes`. */
export function storeText(address: number, text: string, from: number, length: number): void {
  const units = "" + text;
  const [start, first, count] = [address | 0, from | 0, length | 0];
  for (let index = 0; index < count; index++) __js2b_store(start + index, __js2b_unit_at(units, first + index));
}

export const ERROR = { again: 6, isDirectory: 31, nameTooLong: 37, noEntry: 44, notGranted: 76 };

/** The errors of WASI that a program meets, by number: node's code and text. */
const ERRORS: Record<number, readonly [code: string, text: string]> = {
  2: ["EACCES", "permission denied"],
  6: ["EAGAIN", "resource temporarily unavailable"],
  8: ["EBADF", "bad file descriptor"],
  10: ["EBUSY", "resource busy or locked"],
  20: ["EEXIST", "file already exists"],
  22: ["EFBIG", "file too large"],
  27: ["EINTR", "interrupted system call"],
  28: ["EINVAL", "invalid argument"],
  29: ["EIO", "i/o error"],
  31: ["EISDIR", "illegal operation on a directory"],
  32: ["ELOOP", "too many symbolic links encountered"],
  33: ["EMFILE", "too many open files"],
  34: ["EMLINK", "too many links"],
  37: ["ENAMETOOLONG", "name too long"],
  41: ["ENFILE", "file table overflow"],
  44: ["ENOENT", "no such file or directory"],
  48: ["ENOMEM", "not enough memory"],
  51: ["ENOSPC", "no space left on device"],
  52: ["ENOSYS", "function not implemented"],
  54: ["ENOTDIR", "not a directory"],
  55: ["ENOTEMPTY", "directory not empty"],
  58: ["ENOTSUP", "operation not supported on socket"],
  63: ["EPERM", "operation not permitted"],
  64: ["EPIPE", "broken pipe"],
  69: ["EROFS", "read-only file system"],
  70: ["ESPIPE", "invalid seek"],
  75: ["EXDEV", "cross-device link not permitted"],
  // `ERROR.notGranted`: the host did not grant the program this.
  76: ["EPERM", "operation not permitted"],
};

/** Node's error for an argument that a function does not take. */
export const refusal = (message: string, Kind: typeof TypeError | typeof RangeError = TypeError): Error => {
  const error = new Kind(message) as Error & Record<string, unknown>;
  error.code = Kind === RangeError ? "ERR_OUT_OF_RANGE" : "ERR_INVALID_ARG_TYPE";
  return error;
};

/** Throws node's error for the error number of a call; 0 is success. */
export function check(errno: number, syscall: string, path?: string): void {
  if (errno === 0) return;
  const [code, text] = ERRORS[errno] ?? ["UNKNOWN", `unknown error ${errno}`];
  const place = path === undefined ? "" : ` '${path}'`;
  // Written one by one: `Object.assign` brings 100 KB of generic code.
  const error = new Error(`${code}: ${text}, ${syscall}${place}`) as Error & Record<string, unknown>;
  error.errno = -errno;
  error.code = code;
  error.syscall = syscall;
  if (path !== undefined) error.path = path;
  throw error;
}
