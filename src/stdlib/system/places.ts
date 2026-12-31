// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9287) Where a path leads in a WASI host, which opens files only below the directories that it granted. */
import { BYTES, BYTES_SIZE, ERROR, WORDS, __js2b_load_word, check, loadBytes, storeBytes } from "./memory.js";
import { decode, encode } from "./text-coding.js";

function __js2b_fd_prestat_get(descriptor: number, _result: number): number {
  return descriptor;
}
function __js2b_fd_prestat_dir_name(descriptor: number, _path: number, _length: number): number {
  return descriptor;
}

/** What `path_open` does with a file that is there, or not. */
export const [CREATE, DIRECTORY_ONLY, EXCLUSIVE, TRUNCATE] = [1, 2, 4, 8];
/** Its flag for writing at the end. */
export const APPEND = 1;
/** The rights to read, to write, and to seek, tell and ask for the size. */
export const [MAY_READ, MAY_WRITE, MAY_ASK] = [2, 64, 4 + 32 + 0x200000];

/** Where a file is: below a directory that the host granted, by the text at `at` in the shared memory. */
export interface Place {
  readonly directory: number;
  readonly at: number;
  readonly length: number;
}

/** The parts of a path: `.` and empty ones say nothing, and `..` takes back the one before. */
export function partsOf(path: string): string[] {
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
    const length = __js2b_load_word(WORDS + 4);
    check(__js2b_fd_prestat_dir_name(descriptor, BYTES, length), "open");
    const name = decode(loadBytes(BYTES, length));
    granted.push({ descriptor, absolute: name.startsWith("/"), parts: partsOf(name) });
  }
  return granted;
}

/** The longest granted directory that holds the path of these parts. */
function holderOf(parts: readonly string[], absolute: boolean) {
  let best: ReturnType<typeof grantedDirectories>[number] | undefined;
  for (const directory of grantedDirectories()) {
    if (directory.absolute !== absolute || (best && best.parts.length >= directory.parts.length)) continue;
    if (directory.parts.every((part, index) => part === parts[index])) best = directory;
  }
  return best;
}

/** Puts the path below the granted directory that holds it into the shared memory, from `at` on. */
export function locate(path: string, syscall: string, at = BYTES): Place {
  if (path.includes("\0")) throw new TypeError("The argument 'path' must be a string without null bytes.");
  const absolute = path.startsWith("/");
  const parts = partsOf(path);
  // The program is in `/` (`process.cwd()`), so that `x` and `/x` are the same file.
  const best = holderOf(parts, absolute) ?? holderOf(parts, !absolute);
  if (best === undefined || path === "") return check(ERROR.noEntry, syscall, path) as never;
  // A path that ends with a slash names a directory only.
  const end = path.endsWith("/") ? "/" : "";
  const below = (parts.slice(best.parts.length).join("/") || ".") + end;
  return { directory: best.descriptor, at, length: storePath(below, syscall, at) };
}

/** Puts `path` as it is into the shared memory, and says how many bytes it has. */
export function storePath(path: string, syscall: string, at: number): number {
  const bytes = encode(path);
  if (at + bytes.length > BYTES + BYTES_SIZE) check(ERROR.nameTooLong, syscall, path);
  storeBytes(at, bytes, 0, bytes.length);
  return bytes.length;
}
