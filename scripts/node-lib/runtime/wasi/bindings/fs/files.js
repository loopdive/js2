// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * In place of `bindings/fs/files.js` in a WASI command: the files of the host below the directories it granted. What
 * WASI does not tell is what every user may do (Node says the same on Windows), and what it cannot do is `ENOSYS`.
 */
const { O_WRONLY, O_RDWR, O_CREAT, O_EXCL, O_TRUNC, O_APPEND, O_DIRECTORY, O_NOFOLLOW, O_DSYNC, O_NONBLOCK, O_SYNC } =
  requireBuiltin.library.internalBinding("constants").fs;
const nodes = requireBuiltin.library.internalBinding("fs/nodes");
const { SECTOR_SIZE, Refusal, refuse, isDirectory, textOf, namesIn } = nodes;
const { RESULT, loadLong, storeLong, loadType, takeOpened, operations } =
  requireBuiltin.library.internalBinding("fs/descriptors");
const { close } = operations;
const { at, atBoth, stat, statOrNothing, readlink, realpath, symlink, unlink } =
  requireBuiltin.library.internalBinding("fs/links");
const { calls, check, decode, WORDS, BYTES, BYTES_SIZE, loadWord, loadBytes } =
  requireBuiltin.library.internalBinding("wasi");
const { CREATE, DIRECTORY_ONLY, EXCLUSIVE, TRUNCATE, APPEND, MAY_READ, MAY_WRITE, MAY_ASK } =
  requireBuiltin.library.internalBinding("wasi");
const unsupported = () => refuse("ENOSYS");

/** Where a call finds two times, or a place in a directory. */
const [FIRST_LONG, SECOND_LONG] = [WORDS + 176, WORDS + 184];

/** More of what `path_open` gets: when a write is through, and that nothing waits. */
const [DATA_SYNC, NO_WAIT, SYNC] = [2, 4, 16];
/** The rights to read a directory, to set the size, and those that every file has: to have it written, and its times. */
const [MAY_LIST, MAY_RESIZE, MAY_ALWAYS] = [0x4000, 0x400000, MAY_ASK + 0x10 + 0x800000];

function openPath(path, isFollowed, how, rights, flags) {
  at(
    path,
    (directory, text, length) =>
      calls.path_open(directory, isFollowed ? 1 : 0, text, length, how, rights, rights, flags, RESULT),
    isFollowed,
  );
  return takeOpened();
}

/** The names in a directory with what the host says of each: its type. */
function entriesOf(path) {
  const descriptor = openPath(path, true, DIRECTORY_ONLY, MAY_READ + MAY_LIST + MAY_ALWAYS, 0);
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
        if (name !== "." && name !== "..") entries.push([name, { mode: loadType(entry + 20) }]);
        entry += HEAD + length;
      }
    }
  } finally {
    close(descriptor);
  }
  return entries;
}

const mkdir = (path) => at(path, calls.path_create_directory);

/** The first of the directories it made, or undefined where all of them were there. */
function mkdirAll(path) {
  const text = textOf(path) || refuse("ENOENT");
  const names = namesIn(text);
  const pathOf = (count) => `${text.startsWith("/") ? "/" : ""}${names.slice(0, count).join("/")}`;
  let there = names.length;
  let node;
  while (there > 0 && (node = statOrNothing(pathOf(there))) === undefined) there--;
  if (node && !isDirectory(node)) refuse(there === names.length ? "EEXIST" : "ENOTDIR");
  for (let count = there + 1; count <= names.length; count++) if (names[count - 1] !== "..") mkdir(pathOf(count));
  return there < names.length ? pathOf(there + 1) : undefined;
}

const rmdir = (path) => (/(?:^|\/)\.$/.test(textOf(path)) ? refuse("EINVAL") : at(path, calls.path_remove_directory));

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
    (flags & O_DIRECTORY ? DIRECTORY_ONLY : 0) |
    (flags & O_EXCL ? EXCLUSIVE : 0) |
    (flags & O_TRUNC ? TRUNCATE : 0);
  const settings =
    (flags & O_APPEND ? APPEND : 0) |
    ((flags & O_SYNC) === O_SYNC ? SYNC : flags & O_DSYNC ? DATA_SYNC : 0) |
    (flags & O_NONBLOCK ? NO_WAIT : 0);
  const rights = MAY_ALWAYS + (flags & O_WRONLY ? 0 : MAY_READ + MAY_LIST) + (isWriting ? MAY_WRITE + MAY_RESIZE : 0);
  return openPath(path, !(flags & O_NOFOLLOW), how, rights, settings);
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
    at(
      place.path,
      (directory, text, length) =>
        calls.path_filestat_set_times(directory, place.isFollowed ? 1 : 0, text, length, FIRST_LONG, SECOND_LONG, BOTH),
      place.isFollowed,
    );
}

const pathOperations = {
  stat,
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
  symlink,
  open,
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
for (const [name, operation] of Object.entries({ ...operations, ...pathOperations }))
  module.exports[name] = refusing(operation);

Object.assign(module.exports, {
  statsOf: (node, isBigint) => nodes.statsOf(node, node.size, Math.ceil(node.size / SECTOR_SIZE), isBigint),
  hasStandardStreams: true,
  // The host tells of no change.
  watchers: undefined,
  systemType: undefined,
  setOwner: unsupported,
  makeSocket: unsupported,
});
