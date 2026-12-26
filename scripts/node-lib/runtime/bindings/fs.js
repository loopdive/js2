// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's file system calls (`src/node_file.cc`) on the files that a program without a system has (`fs/files.js`), or on
// those of its WASI host (`wasi/bindings/fs/files.js`).
const files = requireBuiltin.library.internalBinding("fs/files");
const nodes = requireBuiltin.library.internalBinding("fs/nodes");
const { FSReqCallback, kUsePromises, systemError, answer, encoded, listDirectory } =
  requireBuiltin.library.internalBinding("fs/answers");
const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, COPYFILE_EXCL, COPYFILE_FICLONE_FORCE } =
  requireBuiltin.library.internalBinding("constants").fs;
const binding = module.exports;
const STATS_FIELDS = 18;
const STATFS_FIELDS = 8;
const { BLOCK_SIZE } = nodes;

Object.assign(binding, { FSReqCallback, kUsePromises });
// Most programs watch no file.
Object.defineProperty(binding, "StatWatcher", {
  get: () => requireBuiltin.library.internalBinding("fs/watching").StatWatcher,
  enumerable: true,
});

/** Defines operations by name: `work` gets the arguments, of which `pathCount` are the paths that an error names. */
function define(pathCount, operations, syscalls = {}) {
  for (const [name, work] of Object.entries(operations))
    binding[name] = (...args) => answer(args, syscalls[name] ?? name, args.slice(0, pathCount), () => work(...args));
}

function refuseDirectory(node) {
  if (nodes.isDirectory(node)) nodes.refuse("EISDIR");
  return node;
}

function withDescriptor(descriptor, work) {
  try {
    return work(descriptor);
  } finally {
    files.close(descriptor);
  }
}

const COPY_SIZE = 1 << 16;
/** Makes the file `copy` what `source` is, unless they are the same one. */
function copyBytes(source, copy) {
  const [from, to] = [files.statOf(source), files.statOf(copy)];
  if (from.number === to.number && from.device === to.device) return;
  files.truncate(copy, 0);
  const part = new Uint8Array(COPY_SIZE);
  for (let size = files.read(source, part); size > 0; size = files.read(source, part))
    files.write(copy, part.subarray(0, size));
}

/** What `work` answers, or `undefined` where the path it is about leads nowhere. */
function unlessMissing(work) {
  try {
    return work();
  } catch (reason) {
    if (reason.code === "ENOENT" || reason.code === "ENOTDIR") return undefined;
    throw reason;
  }
}

const statAt = (isFollowed) => (path, isBigint, request, throwIfNoEntry) => {
  const stats = () => files.statsOf(files.stat(path, isFollowed), isBigint);
  return throwIfNoEntry === false ? unlessMissing(stats) : stats();
};

define(
  1,
  {
    access: files.access,
    stat: statAt(true),
    lstat: statAt(false),
    readdir(path, encoding, withTypes) {
      // `scandir` of libuv sorts.
      const entries = listDirectory(path).sort(([one], [other]) => (one < other ? -1 : 1));
      const names = entries.map(([name]) => encoded(name, encoding));
      return withTypes ? [names, entries.map(([, type]) => type)] : names;
    },
    readlink: (path, encoding) => encoded(files.readlink(path), encoding),
    realpath: (path, encoding) => encoded(files.realpath(path), encoding),
    mkdir: (path, mode, isRecursive) => (isRecursive ? files.mkdirAll : files.mkdir)(path, mode),
    rmdir: files.rmdir,
    unlink: files.unlink,
    chmod: (path, mode) => files.setMode(files.stat(path), mode),
    chown: (path, uid, gid) => files.setOwner(files.stat(path), uid, gid),
    lchown: (path, uid, gid) => files.setOwner(files.stat(path, false), uid, gid),
    utimes: (path, accessed, modified) => files.setTimes(files.stat(path), accessed, modified),
    lutimes: (path, accessed, modified) => files.setTimes(files.stat(path, false), accessed, modified),
    open: files.open,
    openFileHandle: (path, flags, mode) => new binding.FileHandle(files.open(path, flags, mode)),
    statfs(path, isBigint) {
      files.stat(path);
      if (files.systemType === undefined) nodes.refuse("ENOSYS");
      const fields = [files.systemType, BLOCK_SIZE, 0, 0, 0, 0, 0, BLOCK_SIZE];
      return isBigint ? BigInt64Array.from(fields, BigInt) : Float64Array.from(fields);
    },
  },
  { readdir: "scandir", utimes: "utime", lutimes: "lutime", openFileHandle: "open" },
);

define(
  2,
  {
    rename: files.rename,
    link: files.link,
    symlink: files.symlink,
    copyFile(path, dest, mode) {
      const { mode: permissions } = refuseDirectory(files.stat(path));
      if (mode & COPYFILE_FICLONE_FORCE) nodes.refuse("ENOTSUP");
      const isNew = mode & COPYFILE_EXCL ? O_EXCL : 0;
      withDescriptor(files.open(path, O_RDONLY), (source) =>
        withDescriptor(files.open(dest, O_WRONLY | O_CREAT | isNew, permissions), (copy) => copyBytes(source, copy)),
      );
    },
  },
  { copyFile: "copyfile" },
);

/** Node's C++ refuses such an argument at once, also where the outcome comes later. */
function limit(name, index, argument, largest, usual) {
  const operation = binding[name];
  binding[name] = (...args) => {
    if (usual !== undefined) args[index] ??= usual;
    requireBuiltin("internal/validators").validateInteger(args[index], argument, 0, largest);
    return operation(...args);
  };
}
const LARGEST_MODE = 7;
limit("access", 1, "mode", LARGEST_MODE, 0);
limit("copyFile", 2, "mode", LARGEST_MODE, 0);

binding.mkdtemp = (prefix, encoding, ...args) =>
  answer(args, "mkdtemp", [`${prefix}XXXXXX`], () => {
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const end = Array.from({ length: 6 }, () => letters[Math.floor(Math.random() * letters.length)]);
    const path = `${prefix}${end.join("")}`;
    files.mkdir(path, 0o700);
    return encoded(path, encoding);
  });

function isThere(path) {
  try {
    files.stat(path);
    return true;
  } catch {
    return false;
  }
}
binding.existsSync = isThere;
binding.internalModuleStat = (path) => {
  if (!isThere(path)) return systemError("ENOENT", "stat").errno;
  return nodes.isDirectory(files.stat(path)) ? 1 : 0;
};
binding.rmSync = (path) => answer([], "rm", [path], () => unlessMissing(() => files.remove(path)));

/** What `position` says to `files`: nothing where the operation goes on from the last one. */
const positionOf = (position) =>
  (typeof position === "number" || typeof position === "bigint") && position >= 0 ? Number(position) : undefined;
const bytesOf = (view, offset = 0, length = view.byteLength - offset) =>
  new Uint8Array(view.buffer, view.byteOffset + offset, length);

/** One operation after the other on `buffers`, until one of them is not full. */
function onEach(operation, descriptor, buffers, position) {
  let at = positionOf(position);
  let total = 0;
  for (const buffer of buffers) {
    const count = operation(descriptor, bytesOf(buffer), at);
    total += count;
    if (at !== undefined) at += count;
    if (count < buffer.byteLength) break;
  }
  return total;
}

/** 0, 1 and 2 are open, but a program without a system has no operation for them. */
const standardStreams = {};
absent(standardStreams, ["operations on a standard stream"]);
const onDescriptor =
  (work) =>
  (descriptor, ...args) =>
    descriptor <= 2 && !files.hasStandardStreams
      ? standardStreams["operations on a standard stream"]()
      : work(descriptor, ...args);

const descriptorOperations = {
  close: files.close,
  fchmod: (descriptor, mode) => files.setMode(files.statOf(descriptor), mode),
  fchown: (descriptor, uid, gid) => files.setOwner(files.statOf(descriptor), uid, gid),
  fdatasync: files.sync,
  fsync: files.sync,
  fstat: (descriptor, isBigint) => files.statsOf(files.statOf(descriptor), isBigint),
  ftruncate: files.truncate,
  futimes: (descriptor, accessed, modified) => files.setTimes(files.statOf(descriptor), accessed, modified),
  read: (descriptor, buffer, offset, length, position) =>
    files.read(descriptor, bytesOf(buffer, offset, length), positionOf(position)),
  readBuffers: (descriptor, buffers, position) => onEach(files.read, descriptor, buffers, position),
  writeBuffer: (descriptor, buffer, offset, length, position) =>
    files.write(descriptor, bytesOf(buffer, offset, length), positionOf(position)),
  writeBuffers: (descriptor, buffers, position) => onEach(files.write, descriptor, buffers, position),
  writeString: (descriptor, text, position, encoding) =>
    files.write(descriptor, bytesOf(requireBuiltin("buffer").Buffer.from(text, encoding)), positionOf(position)),
};
for (const [name, work] of Object.entries(descriptorOperations)) descriptorOperations[name] = onDescriptor(work);
define(0, descriptorOperations, {
  futimes: "futime",
  readBuffers: "read",
  writeBuffer: "write",
  writeBuffers: "write",
  writeString: "write",
});

const LARGEST_DESCRIPTOR = 2 ** 31 - 1;
limit("close", 0, "fd", LARGEST_DESCRIPTOR);

/** Runs `work` on the file that `file` names or, as a descriptor, is. */
function withOpen(file, flags, mode, work) {
  if (typeof file === "number") return work(file);
  const descriptor = binding.open(file, flags, mode);
  try {
    return work(descriptor);
  } finally {
    binding.close(descriptor);
  }
}
binding.readFileUtf8 = (file, flags) =>
  withOpen(file, flags, 0o666, (descriptor) => {
    const { Buffer } = requireBuiltin("buffer");
    const chunks = [];
    for (;;) {
      const chunk = Buffer.alloc(binding.fstat(descriptor)[8] || BLOCK_SIZE);
      const count = binding.read(descriptor, chunk, 0, chunk.length, -1);
      if (count === 0) return Buffer.concat(chunks).toString();
      chunks.push(chunk.subarray(0, count));
    }
  });
binding.writeFileUtf8 = (file, text, flags, mode) =>
  withOpen(file, flags, mode, (descriptor) => void binding.writeString(descriptor, text, null, "utf8"));

/** What `fs.promises.open` gives a descriptor to; Node closes it too when the object is collected. */
binding.FileHandle = class FileHandle {
  constructor(descriptor) {
    this.fd = descriptor;
  }
  getAsyncId() {
    return 0;
  }
  close() {
    const descriptor = this.releaseFD();
    return binding.close(descriptor, kUsePromises);
  }
  closeSync() {
    binding.close(this.releaseFD());
  }
  releaseFD() {
    const { fd } = this;
    this.fd = -1;
    return fd;
  }
};

binding.kFsStatsFieldsNumber = STATS_FIELDS;
// Twice: `fs.watchFile` compares two states of a file.
binding.statValues = new Float64Array(2 * STATS_FIELDS);
binding.bigintStatValues = new BigInt64Array(2 * STATS_FIELDS);
binding.statFsValues = new Float64Array(STATFS_FIELDS);
binding.bigintStatFsValues = new BigInt64Array(STATFS_FIELDS);
absent(binding, [
  "cpSyncCheckPaths",
  "cpSyncCopyDir",
  "cpSyncOverrideFile",
  "getFormatOfExtensionlessFile",
  "legacyMainResolve",
]);
