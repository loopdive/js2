// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The file system of a program without a system: an empty root that nothing can be written to, and no open file. The
// errors are those that Node's C++ throws for one. Known difference: the root itself is not there when asked for.
const binding = module.exports;
const O_CREAT = 64;
const STATS_FIELDS = 18;
const STATFS_FIELDS = 8;

binding.FSReqCallback = class FSReqCallback {};
/** Stands for the request where Node's functions want a promise. */
binding.kUsePromises = Symbol("fs_use_promises_symbol");
const isRequest = (value) => value === binding.kUsePromises || value instanceof binding.FSReqCallback;

/** Gives an operation's outcome the way its arguments ask for: at once, or later as a promise or to a callback. */
function answer(args, error, value) {
  const request = args.find(isRequest);
  if (request === undefined) {
    if (error) throw error;
    return value;
  }
  const { complete } = requireBuiltin.library.internalBinding("timers");
  if (request === binding.kUsePromises)
    return new Promise((resolve, reject) => complete(() => (error ? reject(error) : resolve(value))));
  return complete(() => (error ? request.oncomplete(error) : request.oncomplete(null, value)));
}

function systemError(code, syscall, path, dest) {
  const { UVException } = requireBuiltin("internal/errors");
  const errno = requireBuiltin("internal/bootstrap/realm").internalBinding("uv")[`UV_${code}`];
  return new UVException({ errno, syscall, path, dest });
}

/** Operations on a path that is not there. */
for (const name of [
  "access",
  "chmod",
  "chown",
  "lchown",
  "readdir",
  "readlink",
  "realpath",
  "rmdir",
  "statfs",
  "unlink",
])
  binding[name] = (path, ...args) => answer(args, systemError("ENOENT", name === "readdir" ? "scandir" : name, path));
binding.utimes = (path, ...args) => answer(args, systemError("ENOENT", "utime", path));
binding.lutimes = (path, ...args) => answer(args, systemError("ENOENT", "lutime", path));
for (const [name, syscall] of [
  ["rename", "rename"],
  ["link", "link"],
  ["copyFile", "copyfile"],
])
  binding[name] = (path, dest, ...args) => answer(args, systemError("ENOENT", syscall, path, dest));
for (const name of ["stat", "lstat"])
  binding[name] = (path, isBigint, request, throwIfNoEntry) =>
    answer([request], throwIfNoEntry === false ? undefined : systemError("ENOENT", name, path));
binding.existsSync = () => false;
binding.internalModuleStat = () => systemError("ENOENT", "stat").errno;
binding.rmSync = () => {};

/** What making something new at `path` ends with: only the root is there. */
const refusal = (path) => (/^\/+[^/]*\/*$/.test(String(path)) ? "EROFS" : "ENOENT");
for (const name of ["open", "openFileHandle"])
  binding[name] = (path, flags, ...args) =>
    answer(args, systemError(flags & O_CREAT ? refusal(path) : "ENOENT", "open", path));
binding.readFileUtf8 = (file) => {
  if (typeof file === "number") return onDescriptor("read")(file);
  throw systemError("ENOENT", "open", file);
};
binding.writeFileUtf8 = (file) => {
  if (typeof file === "number") return onDescriptor("write")(file);
  throw systemError(refusal(file), "open", file);
};
binding.mkdir = (path, mode, isRecursive, ...args) =>
  answer(args, systemError(isRecursive ? "EROFS" : refusal(path), "mkdir", path));
binding.mkdtemp = (prefix, ...args) => answer(args, systemError(refusal(prefix), "mkdtemp", `${prefix}XXXXXX`));
binding.symlink = (target, path, ...args) => answer(args, systemError(refusal(path), "symlink", target, path));

/** 0, 1 and 2 are open, but js2 has no operation for them here. */
const standardStreams = {};
absent(standardStreams, ["operations on a standard stream"]);
function onDescriptor(syscall) {
  return (descriptor, ...args) => {
    if (descriptor <= 2) return standardStreams["operations on a standard stream"]();
    return answer(args, systemError("EBADF", syscall));
  };
}
for (const [name, syscall] of [
  ["close", "close"],
  ["fchmod", "fchmod"],
  ["fchown", "fchown"],
  ["fdatasync", "fdatasync"],
  ["fstat", "fstat"],
  ["fsync", "fsync"],
  ["ftruncate", "ftruncate"],
  ["futimes", "futime"],
  ["read", "read"],
  ["readBuffers", "read"],
  ["writeBuffer", "write"],
  ["writeBuffers", "write"],
  ["writeString", "write"],
])
  binding[name] = onDescriptor(syscall);

binding.kFsStatsFieldsNumber = STATS_FIELDS;
// Twice: `fs.watchFile` compares two states of a file.
binding.statValues = new Float64Array(2 * STATS_FIELDS);
binding.bigintStatValues = new BigInt64Array(2 * STATS_FIELDS);
binding.statFsValues = new Float64Array(STATFS_FIELDS);
binding.bigintStatFsValues = new BigInt64Array(STATFS_FIELDS);
absent(binding, [
  "FileHandle",
  "StatWatcher",
  "cpSyncCheckPaths",
  "cpSyncCopyDir",
  "cpSyncOverrideFile",
  "getFormatOfExtensionlessFile",
  "legacyMainResolve",
]);
