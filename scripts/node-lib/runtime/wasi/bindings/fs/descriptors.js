// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** The open files of a WASI command, and how the host tells the state of a file. */
const { S_IFDIR, S_IFREG, S_IFLNK, S_IFSOCK, S_IFCHR, S_IFBLK } =
  requireBuiltin.library.internalBinding("constants").fs;
const { Refusal, refuse, isDirectory } = requireBuiltin.library.internalBinding("fs/nodes");
const { calls, ERROR, check, readBytes, writeBytes, WORDS, BYTES, BYTES_SIZE, load, loadWord, loadBytes } =
  requireBuiltin.library.internalBinding("wasi");
const { storeNumber, storeBytes } = requireBuiltin.library.internalBinding("wasi");

const FIRST_DESCRIPTOR = 3;
/** Where a call leaves its answer, beside the places that `streams.ts` uses. */
const RESULT = WORDS + 8;

const loadLong = (address) => BigInt(loadWord(address)) + (BigInt(loadWord(address + 4)) << 32n);
function storeLong(address, value) {
  storeNumber(address, Number(value & 0xffffffffn));
  storeNumber(address + 4, Number((value >> 32n) & 0xffffffffn));
}

const FILE_TYPES = [S_IFREG, S_IFBLK, S_IFCHR, S_IFDIR, S_IFREG, S_IFSOCK, S_IFSOCK, S_IFLNK];
/** What the host says at `address`; it does not know every kind of file. */
const loadType = (address) => FILE_TYPES[load(address)] ?? S_IFREG;

const BILLION = 1_000_000_000n;
const timespecAt = (address) => {
  const time = loadLong(address);
  return [Number(time / BILLION), Number(time % BILLION)];
};

/** The state of a file as the host left it, and the `place` it was asked for: a path or a descriptor. */
function loadNode(place) {
  const type = loadType(WORDS + 16);
  const changed = timespecAt(WORDS + 56);
  return {
    place,
    device: loadLong(WORDS),
    number: loadLong(WORDS + 8),
    mode: type | (type === S_IFDIR ? 0o777 : 0o666),
    links: loadLong(WORDS + 24),
    uid: 0,
    gid: 0,
    size: Number(loadLong(WORDS + 32)),
    accessed: timespecAt(WORDS + 40),
    modified: timespecAt(WORDS + 48),
    changed,
    born: changed,
  };
}

/** The descriptors that the program opened: the others are the host's. */
const opened = new Set();
const isStandard = (descriptor) => descriptor < FIRST_DESCRIPTOR;
function openFile(descriptor) {
  if (!isStandard(descriptor) && !opened.has(descriptor)) refuse("EBADF");
  return descriptor;
}

/** Takes the descriptor that `path_open` left. */
function takeOpened() {
  const descriptor = loadWord(RESULT);
  opened.add(descriptor);
  return descriptor;
}

function close(descriptor) {
  openFile(descriptor);
  opened.delete(descriptor);
  check(calls.fd_close(descriptor), "");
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

/** Does `operation`, which the host does not grant a descriptor that was opened for something else: Node says `code`. */
function granted(code, operation) {
  try {
    return operation();
  } catch (error) {
    throw error.errno === -ERROR.notGranted ? new Refusal(code) : error;
  }
}

/** Fills `target` from `position`, or from where the last operation ended, and says how many bytes it was. */
function read(descriptor, target, position) {
  if (!isStandard(descriptor) && isDirectory(statOf(descriptor))) refuse("EISDIR");
  return granted("EBADF", () =>
    inParts(target.length, (done, wanted) => {
      const bytes =
        position === undefined
          ? readBytes(descriptor, wanted)
          : loadBytes(BYTES, atPosition(calls.fd_pread, descriptor, wanted, position + done));
      target.set(bytes, done);
      return bytes.length;
    }),
  );
}

function write(descriptor, source, position) {
  openFile(descriptor);
  return granted("EBADF", () => {
    if (position === undefined) {
      writeBytes(descriptor, source);
      return source.length;
    }
    return inParts(source.length, (done, wanted) => {
      storeBytes(BYTES, source, done, wanted);
      return atPosition(calls.fd_pwrite, descriptor, wanted, position + done);
    });
  });
}

module.exports = {
  RESULT,
  loadLong,
  storeLong,
  loadType,
  loadNode,
  takeOpened,
  operations: {
    close,
    statOf,
    read,
    write,
    sync: (descriptor) => check(calls.fd_sync(openFile(descriptor)), ""),
    truncate: (descriptor, size) =>
      granted("EINVAL", () => check(calls.fd_filestat_set_size(openFile(descriptor), size), "")),
  },
};
