// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * The files of a program without a system, as Linux keeps them on a `tmpfs`: they are there while the program runs, and
 * nothing outside of it sees them. Its only user is root, so that no permission stops it. An operation that Linux
 * refuses throws a `Refusal` with the name of the error.
 */
const { fs: constants } = requireBuiltin.library.internalBinding("constants");
const { S_IFMT, S_IFDIR, S_IFREG, S_IFLNK, S_IFSOCK } = constants;
const { O_RDONLY, O_WRONLY, O_RDWR, O_CREAT, O_EXCL, O_TRUNC, O_APPEND, O_DIRECTORY, O_NOFOLLOW } = constants;
const O_ACCMODE = O_WRONLY | O_RDWR;
const MOST_LINKS = 40;
const LONGEST_NAME = 255;
const BLOCK_SIZE = 4096;
const SECTOR_SIZE = 512;
const TMPFS_MAGIC = 0x01021994;

class Refusal {
  constructor(code) {
    this.code = code;
  }
}

function refuse(code) {
  throw new Refusal(code);
}

/** A moment as the seconds and nanoseconds of a `timespec`. */
function timespec(seconds) {
  const whole = Math.floor(seconds);
  return [whole, Math.floor((seconds - whole) * 1e9)];
}
function now() {
  const milliseconds = Date.now();
  return [Math.floor(milliseconds / 1000), (milliseconds % 1000) * 1e6];
}

let nodeCount = 0;
/** A directory has `entries`, a file `bytes` of which `size` are its own, a symbolic link its `target`. */
function makeNode(type, permissions, content) {
  const time = now();
  return {
    number: ++nodeCount,
    mode: type | permissions,
    uid: 0,
    gid: 0,
    links: type === S_IFDIR ? 2 : 1,
    accessed: time,
    modified: time,
    changed: time,
    born: time,
    ...content,
  };
}

const withoutMask = (mode) => mode & 0o7777 & ~requireBuiltin.library.fileMask;
const makeDirectory = (mode) => makeNode(S_IFDIR, mode, { entries: new Map() });
const makeFile = (mode, bytes = new Uint8Array(0)) => makeNode(S_IFREG, mode, { bytes, size: bytes.length });
const typeOf = (node) => node.mode & S_IFMT;
const isDirectory = (node) => typeOf(node) === S_IFDIR;
const isLink = (node) => typeOf(node) === S_IFLNK;

function touch(node, ...times) {
  const time = now();
  for (const name of times) node[name] = time;
}

const root = makeDirectory(0o755);

/** Each hears by `notice` of what happens to its `node`, or to an entry of that directory. */
const watchers = new Set();
function tell(node, kind, name) {
  for (const watcher of watchers) watcher.notice(node, kind, name);
}
/** What changed in `node` itself: the directories that it is in say so too. */
function tellOfChange(node) {
  for (const watcher of watchers) {
    watcher.notice(node, "change");
    for (const [name, entry] of watcher.node.entries ?? [])
      if (entry === node) watcher.notice(watcher.node, "change", name);
  }
}

function put(directory, name, node) {
  directory.entries.set(name, node);
  if (isDirectory(node)) directory.links++;
  touch(directory, "modified", "changed");
  tell(directory, "rename", name);
}

function take(directory, name) {
  const node = directory.entries.get(name);
  directory.entries.delete(name);
  if (isDirectory(node)) directory.links--;
  node.links -= isDirectory(node) ? 2 : 1;
  touch(node, "changed");
  touch(directory, "modified", "changed");
  tell(directory, "rename", name);
  tell(node, "rename");
}

const textOf = (path) => (typeof path === "string" ? path : requireBuiltin("buffer").Buffer.from(path).toString());
function absolutePath(path) {
  const text = textOf(path);
  if (text === "") refuse("ENOENT");
  return text.startsWith("/") ? text : `${requireBuiltin.library.process.cwd()}/${text}`;
}
const byteLength = (text) => requireBuiltin("buffer").Buffer.byteLength(text);
const isTooLong = (name) =>
  name.length > LONGEST_NAME || (3 * name.length > LONGEST_NAME && byteLength(name) > LONGEST_NAME);
const namesIn = (path) => path.split("/").filter((name) => name !== "" && name !== ".");

/**
 * Where `path` leads: the names from the root (`trail`, each with its node) to the last one, whose node is missing where
 * nothing is there yet. `isFollowed` says whether a symbolic link at the end is followed too.
 */
function find(path, isFollowed = true) {
  const absolute = absolutePath(path);
  const trail = [{ name: "", node: root }];
  const names = namesIn(absolute);
  // `a/` and `a/.` name the directory that `a` is or leads to.
  const isAsDirectory = /\/\.?$/.test(absolute);
  let linkCount = 0;
  for (let index = 0; index < names.length; index++) {
    const name = names[index];
    const { node: directory } = trail.at(-1);
    if (directory === undefined) refuse("ENOENT");
    if (!isDirectory(directory)) refuse("ENOTDIR");
    if (isTooLong(name)) refuse("ENAMETOOLONG");
    if (name === "..") {
      if (trail.length > 1) trail.pop();
      continue;
    }
    const node = directory.entries.get(name);
    const isLast = index === names.length - 1;
    if (node === undefined || !isLink(node) || (isLast && !isFollowed && !isAsDirectory)) {
      trail.push({ name, node });
      continue;
    }
    if (++linkCount > MOST_LINKS) refuse("ELOOP");
    if (node.target.startsWith("/")) trail.splice(1);
    names.splice(0, index + 1, ...namesIn(node.target));
    index = -1;
  }
  const { name, node } = trail.at(-1);
  if (isAsDirectory && node !== undefined && !isDirectory(node)) refuse("ENOTDIR");
  return { trail, name, node, parent: trail.at(-2)?.node, isAsDirectory };
}

function existing(path, isFollowed) {
  const found = find(path, isFollowed);
  return found.node === undefined ? refuse("ENOENT") : found;
}

const nameOf = ({ trail }) => trail.map(({ name }) => name).join("/") || "/";

/**
 * The entry of a directory that `path` names, for what makes, moves or removes one: `a/` is `a` itself and not what a
 * link there leads to. `dots` is a last name that is no entry's.
 */
function entryAt(path) {
  const text = textOf(path);
  const bare = text.replace(/(?<=[^/])\/+$/, "");
  const { trail, name, node, parent } = find(bare, false);
  return { trail, name, node, parent, hasSlash: bare !== text, dots: /(?:^|\/)(\.\.?)$/.exec(bare)?.[1] };
}
function existingEntryAt(path) {
  const entry = entryAt(path);
  return entry.node === undefined ? refuse("ENOENT") : entry;
}

/** Puts `make()` at `path`, where nothing may be. */
function create(path, make) {
  const { parent, name, node, hasSlash, dots } = entryAt(path);
  if (node !== undefined) refuse("EEXIST");
  const made = make();
  if (dots || (hasSlash && !isDirectory(made))) refuse("ENOENT");
  put(parent, name, made);
  return made;
}

/** The bytes of `file` from now on, at least `size` of them. */
function reserve(file, size) {
  if (size <= file.bytes.length) return;
  const grown = new Uint8Array(Math.max(size, 2 * file.bytes.length));
  grown.set(file.bytes.subarray(0, file.size));
  file.bytes = grown;
}

function resize(file, size) {
  reserve(file, size);
  // What a file gets back is zero.
  if (size < file.size) file.bytes.fill(0, size, file.size);
  file.size = size;
  touch(file, "modified", "changed");
  tellOfChange(file);
}

/** The open files by their descriptor; 0, 1 and 2 are the standard streams, which are none of these. */
const opened = [undefined, undefined, undefined];
const FIRST_DESCRIPTOR = opened.length;

function openNode(node, flags) {
  let descriptor = FIRST_DESCRIPTOR;
  while (opened[descriptor] !== undefined) descriptor++;
  opened[descriptor] = { node, flags, position: 0 };
  return descriptor;
}

const openFile = (descriptor) => opened[descriptor] ?? refuse("EBADF");
const isWritable = ({ flags }) => (flags & O_ACCMODE) !== O_RDONLY;

/** The state of `node` in the order of `StatsBase` (`FsStatsOffset`), as `TypedArray` holds it. */
function statsOf(node, isBigint) {
  const size = node.size ?? (isLink(node) ? byteLength(node.target) : BLOCK_SIZE);
  const blocks = node.size === undefined ? 0 : Math.ceil(size / BLOCK_SIZE) * (BLOCK_SIZE / SECTOR_SIZE);
  const fields = [1, node.mode, node.links, node.uid, node.gid, 0, BLOCK_SIZE, node.number, size, blocks];
  fields.push(...node.accessed, ...node.modified, ...node.changed, ...node.born);
  return isBigint ? BigInt64Array.from(fields, BigInt) : Float64Array.from(fields);
}

function removeEntry({ parent, name }) {
  if (parent === undefined) refuse("EBUSY");
  take(parent, name);
}

Object.assign(module.exports, {
  Refusal,
  textOf,
  watchers,
  statsOf,
  remove: (path) => removeEntry(existingEntryAt(path)),

  directoryTypes: { S_IFDIR, S_IFLNK, S_IFSOCK },
  typeOf,
  BLOCK_SIZE,
  hasStandardStreams: false,
  systemType: TMPFS_MAGIC,

  stat: (path, isFollowed) => existing(path, isFollowed).node,
  realpath: (path) => nameOf(existing(path)),

  directoryPath(path) {
    const found = existing(path);
    return isDirectory(found.node) ? nameOf(found) : refuse("ENOTDIR");
  },

  entriesOf(path) {
    const { node } = existing(path);
    return isDirectory(node) ? node.entries : refuse("ENOTDIR");
  },

  readlink(path) {
    const { node } = existing(path, false);
    return isLink(node) ? node.target : refuse("EINVAL");
  },

  access(path, mode) {
    const { node } = existing(path);
    if (mode & constants.X_OK && !isDirectory(node) && !(node.mode & 0o111)) refuse("EACCES");
  },

  mkdir: (path, mode) => void create(path, () => makeDirectory(withoutMask(mode))),

  /** The first of the directories it made, or undefined where all of them were there. */
  mkdirAll(path, mode) {
    const names = namesIn(absolutePath(path));
    let first;
    let made = "";
    for (const [index, name] of names.entries()) {
      made += `/${name}`;
      const { node } = find(made);
      if (node === undefined) {
        // A link that leads nowhere.
        if (find(made, false).node !== undefined) refuse("ENOENT");
        module.exports.mkdir(made, mode);
        first ??= made;
      } else if (!isDirectory(node)) refuse(index === names.length - 1 ? "EEXIST" : "ENOTDIR");
    }
    return first;
  },

  symlink: (target, path) =>
    void create(path, () => makeNode(S_IFLNK, 0o777, { target: textOf(target) || refuse("ENOENT") })),

  makeSocket: (path) => create(path, () => makeNode(S_IFSOCK, withoutMask(0o777), {})),

  link(path, newPath) {
    const { node } = existing(path, false);
    if (isDirectory(node)) refuse("EPERM");
    create(newPath, () => node);
    node.links++;
    touch(node, "changed");
  },

  unlink(path) {
    const entry = existingEntryAt(path);
    if (isDirectory(entry.node)) refuse("EISDIR");
    if (entry.hasSlash) refuse("ENOTDIR");
    removeEntry(entry);
  },

  rmdir(path) {
    const entry = existingEntryAt(path);
    if (!isDirectory(entry.node)) refuse("ENOTDIR");
    if (entry.dots === ".") refuse("EINVAL");
    if (entry.dots || (entry.parent !== undefined && entry.node.entries.size > 0)) refuse("ENOTEMPTY");
    removeEntry(entry);
  },

  rename(path, newPath) {
    const from = entryAt(path);
    const to = entryAt(newPath);
    if (from.dots || to.dots || from.parent === undefined || to.parent === undefined) refuse("EBUSY");
    if (from.node === undefined) refuse("ENOENT");
    if ((from.hasSlash || to.hasSlash) && !isDirectory(from.node)) refuse("ENOTDIR");
    if (from.node === to.node) return;
    if (to.trail.some(({ node }) => node === from.node)) refuse("EINVAL");
    if (to.node !== undefined) {
      if (isDirectory(from.node) && !isDirectory(to.node)) refuse("ENOTDIR");
      if (!isDirectory(from.node) && isDirectory(to.node)) refuse("EISDIR");
      if (to.node.entries?.size > 0) refuse("ENOTEMPTY");
      take(to.parent, to.name);
    }
    const { links } = from.node;
    take(from.parent, from.name);
    from.node.links = links;
    put(to.parent, to.name, from.node);
  },

  open(path, flags, mode) {
    const isExclusive = flags & O_CREAT && flags & O_EXCL;
    const { parent, name, node: found, isAsDirectory } = find(path, !isExclusive && !(flags & O_NOFOLLOW));
    let node = found;
    if (node === undefined) {
      if (!(flags & O_CREAT)) refuse("ENOENT");
      if (isAsDirectory) refuse("EISDIR");
      node = makeFile(withoutMask(mode));
      put(parent, name, node);
    } else if (isExclusive) refuse("EEXIST");
    if (isLink(node)) refuse(flags & O_DIRECTORY ? "ENOTDIR" : "ELOOP");
    if (typeOf(node) === S_IFSOCK) refuse("ENXIO");
    if (isDirectory(node) ? isWritable({ flags }) || flags & O_CREAT : flags & O_DIRECTORY)
      refuse(isDirectory(node) ? "EISDIR" : "ENOTDIR");
    if (flags & O_TRUNC && !isDirectory(node)) resize(node, 0);
    return openNode(node, flags);
  },

  close(descriptor) {
    openFile(descriptor);
    opened[descriptor] = undefined;
  },

  statOf: (descriptor) => openFile(descriptor).node,

  /** Nothing waits to be written. */
  sync: (descriptor) => void openFile(descriptor),

  /** Fills `target` from `position`, or from where the last operation ended, and says how many bytes it was. */
  read(descriptor, target, position) {
    const file = openFile(descriptor);
    if ((file.flags & O_ACCMODE) === O_WRONLY) refuse("EBADF");
    const { node } = file;
    if (isDirectory(node)) refuse("EISDIR");
    const start = Math.min(position ?? file.position, node.size);
    const count = Math.min(target.length, node.size - start);
    target.set(node.bytes.subarray(start, start + count));
    if (position === undefined) file.position += count;
    touch(node, "accessed");
    return count;
  },

  write(descriptor, source, position) {
    const file = openFile(descriptor);
    if (!isWritable(file)) refuse("EBADF");
    const { node } = file;
    const start = file.flags & O_APPEND ? node.size : (position ?? file.position);
    const end = start + source.length;
    if (source.length > 0) {
      reserve(node, end);
      node.bytes.set(source, start);
      node.size = Math.max(node.size, end);
      touch(node, "modified", "changed");
      tellOfChange(node);
    }
    if (position === undefined) file.position = end;
    return source.length;
  },

  truncate(descriptor, size) {
    const file = openFile(descriptor);
    if (!isWritable(file)) refuse("EINVAL");
    resize(file.node, size);
  },

  setMode(node, mode) {
    node.mode = typeOf(node) | (mode & 0o7777);
    touch(node, "changed");
    tellOfChange(node);
  },

  setOwner(node, uid, gid) {
    if (uid !== -1) node.uid = uid;
    if (gid !== -1) node.gid = gid;
    touch(node, "changed");
    tellOfChange(node);
  },

  setTimes(node, accessed, modified) {
    node.accessed = timespec(accessed);
    node.modified = timespec(modified);
    touch(node, "changed");
    tellOfChange(node);
  },
});

// What is there from the start: the program's directory and `os.tmpdir()`, and the files that the build brings.
const { mkdirAll } = module.exports;
mkdirAll(requireBuiltin.library.process.cwd(), 0o755);
mkdirAll("/tmp", 0o777);
for (const [path, encoded] of Object.entries(requireBuiltin.library.givenFiles ?? {})) {
  mkdirAll(path.slice(0, path.lastIndexOf("/")) || "/", 0o755);
  create(path, () => makeFile(0o644, new Uint8Array(requireBuiltin("buffer").Buffer.from(encoded, "latin1"))));
}
