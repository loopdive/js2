// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) The synchronous functions of `node:fs` over a WASI host, which opens files below the directories it granted. */
import {
  BYTES,
  BYTES_SIZE,
  ERROR,
  WORDS,
  __js2b_load,
  __js2b_load_bytes,
  __js2b_load_word,
  __js2b_store_bytes,
  check,
  refusal,
} from "./memory.js";
import { APPEND, CREATE, EXCLUSIVE, MAY_ASK, MAY_READ, MAY_WRITE, TRUNCATE, locate } from "./places.js";
import { SIZE, VECTOR, bytesOf, readBytes, readInto, shareBytes, writeBytes } from "./streams.js";
import { type Buffer, type Encoding, decode, encode, joined } from "./text-coding.js";

function __js2b_fd_close(descriptor: number): number {
  return descriptor;
}
function __js2b_fd_pread(descriptor: number, _vectors: number, _count: number, _at: number, _size: number): number {
  return descriptor;
}
function __js2b_fd_pwrite(descriptor: number, _vectors: number, _count: number, _at: number, _size: number): number {
  return descriptor;
}
function __js2b_path_open(
  directory: number,
  _follow: number,
  _path: number,
  _length: number,
  _create: number,
  _rights: number,
  _inherited: number,
  _flags: number,
  _result: number,
): number {
  return directory;
}
function __js2b_path_filestat_get(
  directory: number,
  _follow: number,
  _path: number,
  _length: number,
  _result: number,
): number {
  return directory;
}

type Data = string | ArrayBufferView;
type Options = Encoding | { readonly encoding?: Encoding; readonly flag?: string };

const FOLLOW = 1;
/** The kind of a file. */
const DIRECTORY = 3;

const FLAGS: Record<string, readonly [create: number, rights: number, flags: number]> = {
  r: [0, MAY_READ, 0],
  "r+": [0, MAY_READ + MAY_WRITE, 0],
  w: [CREATE + TRUNCATE, MAY_WRITE, 0],
  "w+": [CREATE + TRUNCATE, MAY_READ + MAY_WRITE, 0],
  a: [CREATE, MAY_WRITE, APPEND],
  "a+": [CREATE, MAY_READ + MAY_WRITE, APPEND],
};

/** What to ask the host for: `x` in a flag refuses a file that is there, and with `s` every write is through, as all are. */
function modeOf(flag: string): readonly [create: number, rights: number, flags: number] {
  const mode = FLAGS[flag.replace("s", "").replace("x", "")];
  const isExclusive = flag.includes("x");
  if (mode === undefined || (isExclusive && flag.includes("r")))
    throw refusal(`The argument 'flags' is invalid. Received '${flag}'`);
  const [create, rights, flags] = mode;
  return [isExclusive ? create + EXCLUSIVE : create, rights, flags];
}

const encodingIn = (options: Options): Encoding => (typeof options === "object" ? options?.encoding : options);
const flagIn = (options: Options, usual: string): string =>
  (typeof options === "object" ? options?.flag : undefined) ?? usual;

export function openSync(path: string, flag = "r"): number {
  const [create, rights, flags] = modeOf(flag);
  const { directory, length } = locate(String(path), "open");
  const allowed = rights + MAY_ASK;
  check(__js2b_path_open(directory, FOLLOW, BYTES, length, create, allowed, allowed, flags, WORDS), "open", path);
  return __js2b_load_word(WORDS);
}

export function closeSync(descriptor: number): void {
  check(__js2b_fd_close(descriptor), "close");
}

/** The error number that the host answers for the path; behind success the kind of the file is there to read. */
function statusOf(path: string, syscall: string): number {
  const { directory, length } = locate(String(path), syscall);
  return __js2b_path_filestat_get(directory, FOLLOW, BYTES, length, WORDS);
}

export function existsSync(path: string): boolean {
  try {
    return statusOf(path, "access") === 0;
  } catch {
    return false;
  }
}

const isDirectory = (path: string): boolean => statusOf(path, "open") === 0 && __js2b_load(WORDS + 16) === DIRECTORY;

type Position = number | bigint | null | undefined;
/** The position of an operation that goes on from where the file is. */
const CURRENT = -1;

function readingPosition(position: Position): number {
  if (position === null || position === undefined) return CURRENT;
  const at = typeof position === "bigint" ? Number(position) : position;
  if (typeof at !== "number") throw refusal('The "position" argument must be of type bigint or integer.');
  if (Number.isSafeInteger(at) && at >= CURRENT) return at;
  const expected = Number.isInteger(at) ? `>= -1 && <= ${Number.MAX_SAFE_INTEGER}` : "an integer";
  throw refusal(`The value of "position" is out of range. It must be ${expected}. Received ${at}`, RangeError);
}

/** Node writes at the current position where the argument is none. */
const writingPosition = (position: unknown): number =>
  typeof position === "number" && Number.isSafeInteger(position) && position >= 0 ? position : CURRENT;

/** Calls `transfer` for one block after the other, which says how much of it was done, until one was not whole. */
function inBlocks(total: number, transfer: (done: number, wanted: number) => number): number {
  let done = 0;
  let wanted = 0;
  let size = 0;
  do {
    wanted = Math.min(total - done, BYTES_SIZE);
    size = transfer(done, wanted);
    done += size;
  } while (size === wanted && done < total);
  return done;
}

const readAt = (descriptor: number, bytes: Uint8Array, position: number): number =>
  inBlocks(bytes.length, (done, wanted) => {
    shareBytes(wanted);
    check(__js2b_fd_pread(descriptor, VECTOR, 1, position + done, SIZE), "read");
    return __js2b_load_bytes(bytes, done, BYTES, __js2b_load_word(SIZE));
  });

const writeAt = (descriptor: number, bytes: Uint8Array, position: number): number =>
  inBlocks(bytes.length, (done, wanted) => {
    shareBytes(__js2b_store_bytes(bytes, done, BYTES, wanted));
    check(__js2b_fd_pwrite(descriptor, VECTOR, 1, position + done, SIZE), "write");
    return __js2b_load_word(SIZE);
  });

interface Range {
  readonly offset?: number;
  readonly length?: number;
  readonly position?: Position;
}

/** What the arguments behind the bytes name, by themselves or as the fields of one object. */
const rangeOf = (first: number | Range | null | undefined, length: unknown, position: unknown): Range =>
  typeof first === "object" ? (first ?? {}) : ({ offset: first, length, position } as Range);

function partOf(view: ArrayBufferView, range: Range): Uint8Array {
  const bytes = bytesOf(view);
  const from = range.offset ?? 0;
  const count = range.length ?? bytes.length - from;
  if (from < 0 || count < 0 || from + count > bytes.length)
    throw refusal(
      `The value of "length" is out of range. It must be <= ${bytes.length - from}. Received ${count}`,
      RangeError,
    );
  return new Uint8Array(bytes.buffer, bytes.byteOffset + from, count);
}

export function readSync(
  descriptor: number,
  view: ArrayBufferView,
  offsetOrOptions?: number | Range | null,
  length?: number,
  position?: Position,
): number {
  const range = rangeOf(offsetOrOptions, length, position);
  const bytes = partOf(view, range);
  const at = readingPosition(range.position);
  return at === CURRENT ? readInto(descriptor, bytes) : readAt(descriptor, bytes, at);
}

export function writeSync(
  descriptor: number,
  data: Data,
  offsetOrOptions?: number | Range | null,
  lengthOrEncoding?: number | Encoding,
  position?: number | null,
): number {
  const isText = typeof data === "string";
  const range = isText ? { position: offsetOrOptions } : rangeOf(offsetOrOptions, lengthOrEncoding, position);
  const bytes = isText ? encode(data, lengthOrEncoding as Encoding) : partOf(data, range as Range);
  const at = writingPosition(range.position);
  if (at !== CURRENT) return writeAt(descriptor, bytes, at);
  writeBytes(descriptor, bytes);
  return bytes.length;
}

/** `use` of the file: its descriptor, or one that is open only meanwhile. */
function withFile<T>(file: string | number, flag: string, use: (descriptor: number) => T): T {
  if (typeof file === "number") return use(file);
  const descriptor = openSync(file, flag);
  try {
    return use(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export function readFileSync(file: string | number, options?: Options): string | Buffer {
  if (typeof file === "string" && isDirectory(file)) check(ERROR.isDirectory, "read");
  const chunks = withFile(file, flagIn(options, "r"), (descriptor) => {
    const read: Uint8Array[] = [];
    for (let chunk = readBytes(descriptor, BYTES_SIZE); chunk.length > 0; chunk = readBytes(descriptor, BYTES_SIZE))
      read.push(chunk);
    return read;
  });
  const whole = joined(chunks);
  const encoding = encodingIn(options);
  return encoding ? decode(whole, encoding) : whole;
}

export function writeFileSync(file: string | number, data: Data, options?: Options): void {
  const bytes = typeof data === "string" ? encode(data, encodingIn(options)) : bytesOf(data);
  withFile(file, flagIn(options, "w"), (descriptor) => writeBytes(descriptor, bytes));
}

export function appendFileSync(file: string | number, data: Data, options?: Options): void {
  writeFileSync(file, data, { encoding: encodingIn(options), flag: flagIn(options, "a") });
}
