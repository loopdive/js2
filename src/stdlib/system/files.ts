// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) The synchronous functions of `node:fs` over a WASI host, which opens files below the directories it granted. */
import { BYTES, BYTES_SIZE, ERROR, WORDS, check, loadBytes, loadWord, storeBytes } from "./memory.js";
import { readBytes, writeBytes } from "./streams.js";
import { Buffer, type Encoding, decode, encode } from "./text-coding.js";

function __js2b_fd_close(descriptor: number): number {
  return descriptor;
}
function __js2b_fd_prestat_get(descriptor: number, _result: number): number {
  return descriptor;
}
function __js2b_fd_prestat_dir_name(descriptor: number, _path: number, _length: number): number {
  return descriptor;
}
// biome-ignore format: one line for the nine numbers of the call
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
/** Where a file is: below a directory that the host granted. */
interface Place {
  readonly directory: number;
  readonly length: number;
}

const FOLLOW = 1;
const CREATE = 1;
const EXCLUSIVE = 4;
const TRUNCATE = 8;
const APPEND = 1;
/** The rights to read, to write, and to seek, tell and ask for the size. */
const [MAY_READ, MAY_WRITE, MAY_ASK] = [2, 64, 4 + 32 + 0x200000];

const FLAGS: Record<string, readonly [create: number, rights: number, flags: number]> = {
  r: [0, MAY_READ, 0],
  "r+": [0, MAY_READ + MAY_WRITE, 0],
  w: [CREATE + TRUNCATE, MAY_WRITE, 0],
  wx: [CREATE + TRUNCATE + EXCLUSIVE, MAY_WRITE, 0],
  "w+": [CREATE + TRUNCATE, MAY_READ + MAY_WRITE, 0],
  a: [CREATE, MAY_WRITE, APPEND],
  ax: [CREATE + EXCLUSIVE, MAY_WRITE, APPEND],
  "a+": [CREATE, MAY_READ + MAY_WRITE, APPEND],
};

/** The parts of a path: `.` and empty ones say nothing, and `..` takes back the one before. */
function partsOf(path: string): string[] {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
    else parts.push(part);
  }
  return parts;
}

let granted: { readonly descriptor: number; readonly absolute: boolean; readonly parts: string[] }[] | undefined;

/** The directories that the host opened before the program began, from descriptor 3 on. */
function grantedDirectories() {
  if (granted !== undefined) return granted;
  granted = [];
  for (let descriptor = 3; __js2b_fd_prestat_get(descriptor, WORDS) === 0; descriptor++) {
    const length = loadWord(WORDS + 4);
    check(__js2b_fd_prestat_dir_name(descriptor, BYTES, length), "open");
    const name = decode(loadBytes(BYTES, length));
    granted.push({ descriptor, absolute: name.startsWith("/"), parts: partsOf(name) });
  }
  return granted;
}

/** Puts the path below the longest granted directory that holds it into the shared memory. */
function locate(path: string, syscall: string): Place {
  if (path.includes("\0")) throw new TypeError("The argument 'path' must be a string without null bytes.");
  const absolute = path.startsWith("/");
  const parts = partsOf(path);
  let best: ReturnType<typeof grantedDirectories>[number] | undefined;
  for (const directory of grantedDirectories()) {
    if (directory.absolute !== absolute || (best && best.parts.length >= directory.parts.length)) continue;
    if (directory.parts.every((part, index) => part === parts[index])) best = directory;
  }
  if (best === undefined || path === "") return check(ERROR.noEntry, syscall, path) as never;
  const bytes = encode(parts.slice(best.parts.length).join("/") || ".");
  if (bytes.length > BYTES_SIZE) throw new RangeError(`the path is too long: ${path.slice(0, 40)}...`);
  storeBytes(BYTES, bytes, 0, bytes.length);
  return { directory: best.descriptor, length: bytes.length };
}

const encodingIn = (options: Options): Encoding => (typeof options === "object" ? options?.encoding : options);
const flagIn = (options: Options, usual: string): string =>
  (typeof options === "object" ? options?.flag : undefined) ?? usual;

export function openSync(path: string, flag = "r"): number {
  const found = FLAGS[flag];
  if (found === undefined) throw new TypeError(`The argument 'flags' is invalid. Received '${flag}'`);
  const [create, rights, flags] = found;
  const { directory, length } = locate(String(path), "open");
  const allowed = rights + MAY_ASK;
  check(__js2b_path_open(directory, FOLLOW, BYTES, length, create, allowed, allowed, flags, WORDS), "open", path);
  return loadWord(WORDS);
}

export function closeSync(descriptor: number): void {
  check(__js2b_fd_close(descriptor), "close");
}

export function existsSync(path: string): boolean {
  try {
    const { directory, length } = locate(String(path), "access");
    return __js2b_path_filestat_get(directory, FOLLOW, BYTES, length, WORDS) === 0;
  } catch {
    return false;
  }
}

/** The bytes that a view shows, whatever its elements are. */
const bytesOf = ({ buffer, byteOffset, byteLength }: ArrayBufferView): Uint8Array =>
  new Uint8Array(buffer, byteOffset, byteLength);

function refusePosition(position: number | null | undefined): void {
  if (typeof position === "number" && position >= 0)
    throw new Error("node:fs under WASI reads and writes a file from where it is: the position must be null");
}

interface Range {
  readonly offset?: number;
  readonly length?: number;
  readonly position?: number | null;
}

/** The part of `view` that the arguments behind it name, by itself or as the fields of one object. */
function rangeOf(view: ArrayBufferView, first: number | Range | null | undefined, ...rest: unknown[]): Uint8Array {
  const [length, position] = rest as [number | undefined, number | null | undefined];
  const range: Range = typeof first === "object" ? (first ?? {}) : { offset: first, length, position };
  refusePosition(range.position);
  const bytes = bytesOf(view);
  const from = range.offset ?? 0;
  const count = range.length ?? bytes.length - from;
  if (from < 0 || count < 0 || from + count > bytes.length)
    throw new RangeError(
      `The value of "length" is out of range. It must be <= ${bytes.length - from}. Received ${count}`,
    );
  return bytes.subarray(from, from + count);
}

export function readSync(
  descriptor: number,
  view: ArrayBufferView,
  offsetOrOptions?: number | Range | null,
  length?: number,
  position?: number | null,
): number {
  const into = rangeOf(view, offsetOrOptions, length, position);
  const bytes = readBytes(descriptor, into.length);
  into.set(bytes);
  return bytes.length;
}

export function writeSync(
  descriptor: number,
  data: Data,
  offsetOrOptions?: number | Range | null,
  lengthOrEncoding?: number | Encoding,
  position?: number | null,
): number {
  if (typeof data !== "string") {
    const bytes = rangeOf(data, offsetOrOptions, lengthOrEncoding, position);
    writeBytes(descriptor, bytes);
    return bytes.length;
  }
  refusePosition(offsetOrOptions as number | null | undefined);
  const bytes = encode(data, lengthOrEncoding as Encoding);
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
  const chunks = withFile(file, flagIn(options, "r"), (descriptor) => {
    const read: Uint8Array[] = [];
    for (let chunk = readBytes(descriptor, BYTES_SIZE); chunk.length > 0; chunk = readBytes(descriptor, BYTES_SIZE))
      read.push(chunk);
    return read;
  });
  const whole = new Buffer(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.length;
  }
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
