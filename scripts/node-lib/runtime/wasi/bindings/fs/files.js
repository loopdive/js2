// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * In place of `bindings/fs/files.js` in a WASI command: the files of the host below the directories it granted. What
 * WASI does not tell is what every user may do (Node says the same on Windows), and what it cannot do is `ENOSYS`.
 */
const { fs: constants } = requireBuiltin.library.internalBinding("constants");
const { S_IFMT, S_IFDIR, S_IFREG, S_IFLNK, S_IFSOCK, S_IFCHR, S_IFBLK } = constants;
const { O_WRONLY, O_RDWR, O_CREAT, O_EXCL, O_TRUNC, O_APPEND, O_DIRECTORY, O_NOFOLLOW } = constants;
const { O_DSYNC, O_NONBLOCK, O_SYNC } = constants;
const { calls, check, locate, partsOf, readBytes, writeBytes, decode, encode } =
  requireBuiltin.library.internalBinding("wasi");
const { WORDS, BYTES, BYTES_SIZE, load, loadWord, loadBytes, storeNumber, storeBytes } =
  requireBuiltin.library.internalBinding("wasi");
const BLOCK_SIZE = 4096;
const SECTOR_SIZE = 512;
const MOST_LINKS = 40;
const FIRST_DESCRIPTOR = 3;

class Refusal {
  constructor(code) {
    this.code = code;
  }
}
function refuse(code) {
  throw new Refusal(code);
}
const unsupported = () => refuse("ENOSYS");

/** Where a call finds or leaves more than its bytes, beside the places that `streams.ts` uses. */
const [RESULT, FIRST_LONG, SECOND_LONG] = [WORDS + 8, WORDS + 176, WORDS + 184];

const loadLong = (address) => BigInt(loadWord(address)) + (BigInt(loadWord(address + 4)) << 32n);
function storeLong(address, value) {
  storeNumber(address, Number(value & 0xffffffffn));
  storeNumber(address + 4, Number((value >> 32n) & 0xffffffffn));
}

/** What `path_open` gets for Node's flags. */
const [CREATE, DIRECTORY, EXCLUSIVE, TRUNCATE] = [1, 2, 4, 8];
const [APPEND, DATA_SYNC, NO_WAIT, SYNC] = [1, 2, 4, 16];
/** The rights to read a file or a directory, and to write a file, its size and what waits to be written. */
const MAY_READ = 2 + 0x4000;
const MAY_WRITE = 1 + 0x10 + 0x40 + 0x400000;
/** To seek, to tell, to ask for the state and to set the times. */
const MAY_ALWAYS = 4 + 0x20 + 0x200000 + 0x800000;

const FILE_TYPES = [S_IFREG, S_IFBLK, S_IFCHR, S_IFDIR, S_IFREG, S_IFSOCK, S_IFSOCK, S_IFLNK];
const typeOf = (node) => node.mode & S_IFMT;
const isDirectory = (node) => typeOf(node) === S_IFDIR;
const isLink = (node) => typeOf(node) === S_IFLNK;

const textOf = (path) => (typeof path === "string" ? path : requireBuiltin("buffer").Buffer.from(path).toString());
const absolutePath = (path) => {
  const text = textOf(path);
  return text.startsWith("/") ? text : `${requireBuiltin.library.process.cwd()}/${text}`;
};

const BILLION = 1_000_000_000n;
const timespecAt = (address) => {
  const time = loadLong(address);
  return [Number(time / BILLION), Number(time % BILLION)];
};

/** The state of a file as the host left it, and the `place` it was asked for: a path or a descriptor. */
function loadNode(place) {
  const type = FILE_TYPES[load(WORDS + 16)] ?? S_IFREG;
  const changed = timespecAt(WORDS + 56);
  return {
    place,
    device: loadLong(WORDS),
    number: loadLong(WORDS + 8),
    mode: type | (type === S_IFDIR ? 0o777 : 0o666),
    links: loadLong(WORDS + 24),
    size: Number(loadLong(WORDS + 32)),
    accessed: timespecAt(WORDS + 40),
    modified: timespecAt(WORDS + 48),
    changed,
    born: changed,
  };
}

/** Calls `call` with where `path` leads. */
function at(path, call) {
  const place = locate(textOf(path), "");
  check(call(place.directory, place.at, place.length), "");
}
/** The same for two paths. */
function atBoth(path, other, call) {
  const from = locate(textOf(path), "");
  const to = locate(textOf(other), "", from.at + from.length);
  check(call(from.directory, from.at, from.length, to.directory, to.at, to.length), "");
}

function stat(path, isFollowed = true) {
  at(path, (directory, text, length) => calls.path_filestat_get(directory, isFollowed ? 1 : 0, text, length, WORDS));
  return loadNode({ path, isFollowed });
}
function statOrNothing(path, isFollowed) {
  try {
    return stat(path, isFollowed);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

/** The descriptors that the program opened: the others are the host's. */
const opened = new Set();
const isStandard = (descriptor) => descriptor < FIRST_DESCRIPTOR;
function openFile(descriptor) {
  if (!isStandard(descriptor) && !opened.has(descriptor)) refuse("EBADF");
  return descriptor;
}

function openPath(path, isFollowed, how, rights, flags) {
  at(path, (directory, text, length) =>
    calls.path_open(directory, isFollowed ? 1 : 0, text, length, how, rights, rights, flags, RESULT),
  );
  const descriptor = loadWord(RESULT);
  opened.add(descriptor);
  return descriptor;
}

function close(descriptor) {
  openFile(descriptor);
  opened.delete(descriptor);
  check(calls.fd_close(descriptor), "");
}

/** The names in a directory with what the host says of each: its type. */
function entriesOf(path) {
  const descriptor = openPath(path, true, DIRECTORY, MAY_READ + MAY_ALWAYS, 0);
  const entries = [];
  const HEAD = 24;
  storeLong(FIRST_LONG, 0n);
  try {
    for (let isFull = true; isFull; ) {
      check(calls.fd_readdir(descriptor, BYTES, BYTES_SIZE, FIRST_LONG, RESULT), "");
      const end = BYTES + loadWord(RESULT);
      isFull = end === BYTES + BYTES_SIZE;
      for (let entry = BYTES; entry + HEAD <= end; ) {
        const length = loadWord(entry + 16);
        // An entry that was cut comes again with the next call.
        if (entry + HEAD + length > end) break;
        storeLong(FIRST_LONG, loadLong(entry));
        const name = decode(loadBytes(entry + HEAD, length));
        if (name !== "." && name !== "..") entries.push([name, { mode: FILE_TYPES[load(entry + 20)] ?? S_IFREG }]);
        entry += HEAD + length;
      }
    }
  } finally {
    close(descriptor);
  }
  return entries;
}

function readlink(path) {
  let target;
  at(path, (directory, text, length) => {
    const into = text + length;
    const error = calls.path_readlink(directory, text, length, into, BYTES + BYTES_SIZE - into, RESULT);
    if (error === 0) target = decode(loadBytes(into, loadWord(RESULT)));
    return error;
  });
  return target;
}

/** `path` without links on its way. WASI does not say it. */
function realpath(path) {
  let names = partsOf(absolutePath(path));
  let real = "";
  let linkCount = 0;
  while (names.length > 0) {
    const [name, ...rest] = names;
    const next = `${real}/${name}`;
    // Above the directories that the host granted nobody can look.
    const node = rest.length > 0 ? statOrNothing(next, false) : stat(next, false);
    if (node === undefined || !isLink(node)) [real, names] = [next, rest];
    else {
      if (++linkCount > MOST_LINKS) refuse("ELOOP");
      const target = readlink(next);
      names = partsOf(`${target.startsWith("/") ? "" : `${real}/`}${target}/${rest.join("/")}`);
      real = "";
    }
  }
  return real || "/";
}

const mkdir = (path) => at(path, calls.path_create_directory);

/** The first of the directories it made, or undefined where all of them were there. */
function mkdirAll(path) {
  const names = partsOf(absolutePath(path));
  const pathOf = (count) => `/${names.slice(0, count).join("/")}`;
  let there = names.length;
  let node;
  while (there > 0 && (node = statOrNothing(pathOf(there))) === undefined) there--;
  if (node && !isDirectory(node)) refuse(there === names.length ? "EEXIST" : "ENOTDIR");
  for (let count = there + 1; count <= names.length; count++) mkdir(pathOf(count));
  return there < names.length ? pathOf(there + 1) : undefined;
}

const unlink = (path) => at(path, calls.path_unlink_file);
const rmdir = (path) => at(path, calls.path_remove_directory);

/** Removes what is at `path` with all that is in it. */
function remove(path) {
  if (!isDirectory(stat(path, false))) return unlink(path);
  for (const [name] of entriesOf(path)) remove(`${textOf(path)}/${name}`);
  rmdir(path);
}

function open(path, flags) {
  const isWriting = (flags & (O_WRONLY | O_RDWR)) !== 0;
  const how =
    (flags & O_CREAT ? CREATE : 0) |
    (flags & O_DIRECTORY ? DIRECTORY : 0) |
    (flags & O_EXCL ? EXCLUSIVE : 0) |
    (flags & O_TRUNC ? TRUNCATE : 0);
  const settings =
    (flags & O_APPEND ? APPEND : 0) |
    ((flags & O_SYNC) === O_SYNC ? SYNC : flags & O_DSYNC ? DATA_SYNC : 0) |
    (flags & O_NONBLOCK ? NO_WAIT : 0);
  const rights = MAY_ALWAYS + (flags & O_WRONLY ? 0 : MAY_READ) + (isWriting ? MAY_WRITE : 0);
  return openPath(path, !(flags & O_NOFOLLOW), how, rights, settings);
}

function statOf(descriptor) {
  check(calls.fd_filestat_get(openFile(descriptor), WORDS), "");
  return loadNode({ descriptor });
}

/** Calls `transfer` for one part after the other, which says how much of it was done, until one was not whole. */
function inParts(total, transfer) {
  for (let done = 0; ; ) {
    const wanted = Math.min(total - done, BYTES_SIZE);
    const size = transfer(done, wanted);
    done += size;
    if (size < wanted || done === total) return done;
  }
}
/** Hands `size` bytes at a place of the file over, by one of the two calls that take one. */
function atPosition(call, descriptor, size, position) {
  storeNumber(WORDS, BYTES);
  storeNumber(WORDS + 4, size);
  check(call(descriptor, WORDS, 1, position, RESULT), "");
  return loadWord(RESULT);
}

/** WASI says of a directory that it grants no reading of it. */
const refuseDirectory = (descriptor) => void (isDirectory(statOf(descriptor)) && refuse("EISDIR"));

/** Fills `target` from `position`, or from where the last operation ended, and says how many bytes it was. */
function read(descriptor, target, position) {
  openFile(descriptor);
  try {
    return inParts(target.length, (done, wanted) => {
      const bytes =
        position === undefined
          ? readBytes(descriptor, wanted)
          : loadBytes(BYTES, atPosition(calls.fd_pread, descriptor, wanted, position + done));
      target.set(bytes, done);
      return bytes.length;
    });
  } catch (error) {
    if (!isStandard(descriptor)) refuseDirectory(descriptor);
    throw error;
  }
}

function write(descriptor, source, position) {
  openFile(descriptor);
  if (position === undefined) {
    writeBytes(descriptor, source);
    return source.length;
  }
  return inParts(source.length, (done, wanted) => {
    storeBytes(BYTES, source, done, wanted);
    return atPosition(calls.fd_pwrite, descriptor, wanted, position + done);
  });
}

/** `accessed` and `modified`, in seconds, for the calls that set them. */
function storeTimes(accessed, modified) {
  for (const [address, seconds] of [
    [FIRST_LONG, accessed],
    [SECOND_LONG, modified],
  ])
    storeLong(address, BigInt(Math.round(seconds * 1e6)) * 1000n);
}
function setTimes({ place }, accessed, modified) {
  const BOTH = 1 + 4;
  storeTimes(accessed, modified);
  if (place.descriptor !== undefined)
    check(calls.fd_filestat_set_times(place.descriptor, FIRST_LONG, SECOND_LONG, BOTH), "");
  else
    at(place.path, (directory, text, length) =>
      calls.path_filestat_set_times(directory, place.isFollowed ? 1 : 0, text, length, FIRST_LONG, SECOND_LONG, BOTH),
    );
}

/** The state of `node` in the order of `StatsBase` (`FsStatsOffset`), as `TypedArray` holds it. */
function statsOf(node, isBigint) {
  const { device, mode, links, number, size, accessed, modified, changed, born } = node;
  const fields = [device, mode, links, 0, 0, 0, BLOCK_SIZE, number, size, Math.ceil(size / SECTOR_SIZE)];
  fields.push(...accessed, ...modified, ...changed, ...born);
  return isBigint ? BigInt64Array.from(fields, BigInt) : Float64Array.from(fields, Number);
}

const operations = {
  stat,
  statOf,
  entriesOf,
  readlink,
  realpath,
  directoryPath: (path) => (isDirectory(stat(path)) ? realpath(path) : refuse("ENOTDIR")),
  // WASI keeps nobody from a file but by the directory it is in.
  access: (path) => void stat(path),
  mkdir,
  mkdirAll,
  rmdir,
  unlink,
  remove,
  rename: (path, newPath) => atBoth(path, newPath, calls.path_rename),
  link: (path, newPath) => atBoth(path, newPath, (directory, ...given) => calls.path_link(directory, 0, ...given)),
  symlink(target, path) {
    const text = encode(textOf(target));
    const { directory, at: name, length } = locate(textOf(path), "");
    storeBytes(name + length, text, 0, text.length);
    check(calls.path_symlink(name + length, text.length, directory, name, length), "");
  },
  open,
  close,
  read,
  write,
  sync: (descriptor) => check(calls.fd_sync(openFile(descriptor)), ""),
  truncate: (descriptor, size) => check(calls.fd_filestat_set_size(openFile(descriptor), size), ""),
  setTimes,
  /** A mode is only what is told of every file: nothing sets another one. */
  setMode: (node, mode) => ((node.mode ^ mode) & 0o7777 ? unsupported() : undefined),
};

/** An error of a call of WASI as the `Refusal` that `answers.js` names the operation and the paths of. */
const refusing =
  (operation) =>
  (...args) => {
    try {
      return operation(...args);
    } catch (error) {
      throw error.syscall === undefined ? error : new Refusal(error.code);
    }
  };
for (const [name, operation] of Object.entries(operations)) module.exports[name] = refusing(operation);

Object.assign(module.exports, {
  Refusal,
  textOf,
  statsOf,
  typeOf,
  directoryTypes: { S_IFDIR, S_IFLNK, S_IFSOCK },
  BLOCK_SIZE,
  hasStandardStreams: true,
  // The host tells of no change.
  watchers: undefined,
  systemType: undefined,
  setOwner: unsupported,
  makeSocket: unsupported,
});
