// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * In place of `bindings/fs/files.js` in a WASI command: the files of the host below the directories it granted. What
 * WASI does not tell is what every user may do (Node says the same on Windows), and what it cannot do is `ENOSYS`.
 */
const { O_WRONLY, O_RDWR, O_CREAT, O_EXCL, O_TRUNC, O_APPEND, O_DIRECTORY, O_NOFOLLOW, O_DSYNC, O_NONBLOCK, O_SYNC } =
  requireBuiltin.library.internalBinding("constants").fs;
const nodes = requireBuiltin.library.internalBinding("fs/nodes");
const { SECTOR_SIZE, MOST_LINKS, Refusal, refuse, isDirectory, isLink, textOf, namesIn } = nodes;
const { RESULT, loadLong, storeLong, loadType, loadNode, takeOpened, operations } =
  requireBuiltin.library.internalBinding("fs/descriptors");
const { close } = operations;
const { calls, check, locate, storePath, decode, WORDS, BYTES, BYTES_SIZE, loadWord, loadBytes } =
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

/** What ends with `..` behind a name, or with `.`: only the directory there says what that is. */
const UP_TO_DOTS = /^.*\/\.$|^.*\/\.\.(?=\/|$)/s;
/** `path` without `..` behind a link, which the host would take back in the text before it follows the link. */
function direct(path) {
  const dotted = UP_TO_DOTS.exec(path)?.[0];
  return dotted === undefined ? path : `${follow(dotted)}/${path.slice(dotted.length)}`;
}

/** Calls `call` with where `path` leads. */
function at(path, call) {
  const place = locate(direct(textOf(path)), "");
  check(call(place.directory, place.at, place.length), "");
}
/** The same for two paths. */
function atBoth(path, other, call) {
  const [source, target] = [direct(textOf(path)), direct(textOf(other))];
  const from = locate(source, "");
  const to = locate(target, "", from.at + from.length);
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

function openPath(path, isFollowed, how, rights, flags) {
  at(path, (directory, text, length) =>
    calls.path_open(directory, isFollowed ? 1 : 0, text, length, how, rights, rights, flags, RESULT),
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

/** Where `path` leads, without a link on its way; WASI does not say it. */
function follow(path) {
  let root = path.startsWith("/") ? "/" : "";
  let trail = [];
  let names = namesIn(path);
  let linkCount = 0;
  while (names.length > 0) {
    const [name, ...rest] = names;
    const next = [...trail, name];
    names = rest;
    if (name === "..") {
      // Above the root is the root, and above where the program is only the host can look.
      if (trail.length > 0 && trail.at(-1) !== "..") trail.pop();
      else if (root === "") trail = next;
      continue;
    }
    // Above the directories that the host granted nobody can look.
    const node =
      rest.length > 0 && rest[0] !== ".."
        ? statOrNothing(root + next.join("/"), false)
        : stat(root + next.join("/"), false);
    if (node !== undefined && isLink(node)) {
      if (++linkCount > MOST_LINKS) refuse("ELOOP");
      const target = readlink(root + next.join("/"));
      if (target.startsWith("/")) [root, trail] = ["/", []];
      names = [...namesIn(target), ...rest];
    } else if (rest[0] === ".." && !isDirectory(node)) refuse("ENOTDIR");
    else trail = next;
  }
  return root + trail.join("/") || ".";
}

function realpath(path) {
  const text = textOf(path) || refuse("ENOENT");
  const real = follow(text);
  // `a/` and `a/.` are directories only.
  if (/\/\.?$/.test(text)) stat(`${real}/`);
  return real.startsWith("/") ? real : `/${namesIn(`${requireBuiltin.library.process.cwd()}/${real}`).join("/")}`;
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

const unlink = (path) => at(path, calls.path_unlink_file);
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
    at(place.path, (directory, text, length) =>
      calls.path_filestat_set_times(directory, place.isFollowed ? 1 : 0, text, length, FIRST_LONG, SECOND_LONG, BOTH),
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
  symlink(target, path) {
    const text = textOf(target) || refuse("ENOENT");
    at(path, (directory, name, length) =>
      calls.path_symlink(name + length, storePath(text, "", name + length), directory, name, length),
    );
  },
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
