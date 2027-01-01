// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node v24.24, src/node_file.cc. Node's internal/fs/cp/cp-sync.js owns
// filters, single links, single new files and the top-level force policy.
const { library } = requireBuiltin;
const files = library.internalBinding("fs/files");
const { isDirectory, isLink, typeOf, textOf, refuse, Refusal } = library.internalBinding("fs/nodes");
const { answer } = library.internalBinding("fs/answers");
const { S_IFSOCK, S_IFIFO, S_IFREG } = library.internalBinding("constants").fs;
const { sameFile, copyRegular, COPY_SIZE } = library.internalBinding("fs/copy-file");

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

// std::filesystem throws positive system error numbers. The stat and
// copyfile calls in node_file.cc instead report libuv's negative ones.
function filesystemError(reason, syscall, path) {
  if (!(reason instanceof Refusal)) throw reason;
  const { code } = reason;
  const uv = library.internalBinding("uv");
  const errno = -uv["UV_" + code];
  const message = code === "ENOTSUP" ? "Operation not supported" : uv.getErrorMessage(-errno);
  const text = message[0].toUpperCase() + message.slice(1);
  throw Object.assign(new Error(code + ", " + text + " '" + path + "'"), { code, errno, syscall, path });
}

function lookup(path, follow = true) {
  try {
    return files.stat(path, follow);
  } catch (error) {
    if (error instanceof Refusal && error.code === "ENOENT") return undefined;
    throw error;
  }
}

const slash = (path) => (path.endsWith("/") ? path : path + "/");
const contains = (root, path) => path === root || path.startsWith(slash(root));

function rejectSubdirectory(src, dest) {
  fail("ERR_FS_CP_EINVAL", "Cannot copy " + src + " to a subdirectory of self " + dest);
}

// Equivalent to weakly_canonical for a link whose target may not exist.
// Resolve existing intermediate links before appending missing components.
function canonical(path) {
  const { dirname, basename, resolve } = requireBuiltin("path");
  let prefix = path;
  const tail = [];
  while (!lookup(prefix)) {
    const parent = dirname(prefix);
    if (parent === prefix) refuse("ENOENT");
    tail.push(basename(prefix));
    prefix = parent;
  }
  return resolve(files.realpath(prefix), ...tail.reverse());
}

function requireDistinct(from, to, dest) {
  if (from && to && sameFile(from, to)) fail("ERR_FS_CP_EINVAL", "src and dest cannot be the same " + dest);
}

function compare(src, dest, directory, target) {
  requireDistinct(lookup(src), lookup(dest), dest);
  if (directory && !isDirectory(target))
    fail("ERR_FS_CP_DIR_TO_NON_DIR", "Cannot overwrite non-directory " + dest + " with directory " + src);
  if (!directory && isDirectory(target))
    fail("ERR_FS_CP_NON_DIR_TO_DIR", "Cannot overwrite directory " + dest + " with non-directory " + src);
}

function checkPaths(source, destination, dereference, recursive) {
  const src = textOf(source);
  const dest = textOf(destination);
  const syscall = dereference ? "stat" : "lstat";
  // Node's native preflight follows a source link in the default case.
  // With dereference it counts the link as a directory for this check.
  // The JS caller then stats it with the requested policy for the copy.
  const node = answer([], syscall, [src], () => files.stat(src, !dereference));
  const directory = isDirectory(node) || (dereference && isLink(node));
  const target = answer([], syscall, [dest], () => lookup(dest, dereference));
  const parent = requireBuiltin("path").dirname(dest);
  answer([], "cp", [dest], () => {
    if (target) compare(src, dest, directory, target);
    if (directory) {
      // Check the physical parent before creating anything. A symlink can
      // put even an apparently unrelated destination inside the source.
      const reachable = !isLink(node) || lookup(src);
      if (dest.startsWith(slash(src)) || (reachable && contains(files.realpath(src), canonical(parent))))
        rejectSubdirectory(slash(src), dest);
      if (!recursive) fail("ERR_FS_EISDIR", "Recursive option not enabled, cannot copy a directory: " + slash(src));
    }
    if (typeOf(node) === S_IFSOCK) fail("ERR_FS_CP_SOCKET", "Cannot copy a socket file: " + dest);
    if (typeOf(node) === S_IFIFO) fail("ERR_FS_CP_FIFO_PIPE", "Cannot copy a FIFO pipe: " + dest);
    if (!target && parent !== ".") files.mkdirAll(parent, 0o777);
  });
}

function overrideFile(src, dest, mode, preserveTimestamps) {
  // Filtered recursion reaches this binding without a per-file checkPaths.
  // A link in the destination's parent can lead back to the source entry.
  let syscall = "unlink";
  try {
    requireDistinct(files.stat(src), lookup(dest), textOf(dest));
    files.unlink(dest);
    syscall = "cp";
    if (mode) answer([], syscall, [src, dest], () => copyRegular(src, dest, mode, preserveTimestamps));
    else copyRegular(src, dest, mode, preserveTimestamps);
  } catch (reason) {
    filesystemError(reason, syscall, textOf(dest));
  }
}

function copyLink(src, dest, options) {
  const link = files.readlink(src);
  if (options.verbatimSymlinks) return files.symlink(link, dest);
  const { dirname, resolve } = requireBuiltin("path");
  const source = canonical(link.startsWith("/") ? link : slash(dirname(src)) + link);
  const current = lookup(dest);
  if (current && isLink(files.stat(dest, false))) {
    const existing = files.readlink(dest);
    const target = resolve(dirname(dest), existing);
    const node = lookup(src);
    if (!options.dereference && node && isDirectory(node) && contains(source, target))
      rejectSubdirectory(link, existing);
    if (isDirectory(current) && contains(target, source))
      fail("ERR_FS_CP_SYMLINK_TO_SUBDIRECTORY", "cannot overwrite " + existing + " with " + link);
    // Node replaces a destination symlink even with force disabled.
    files.unlink(dest);
  } else if (
    current &&
    typeOf(current) === S_IFREG &&
    (!options.dereference || (!options.force && options.errorOnExist))
  )
    filesystemError(new Refusal("EEXIST"), "cp", dest);
  files.symlink(source, dest);
}

function copyEntry(src, dest, options) {
  const target = lookup(dest);
  if (target) {
    if (isDirectory(target)) refuse("ENOTSUP");
    requireDistinct(files.stat(src), target, dest);
    if (!options.force) {
      if (options.errorOnExist)
        fail("ERR_FS_CP_EEXIST", "Target already exists: cp returned EEXIST (" + dest + " already exists)");
      return;
    }
  }
  options.scratch ??= new Uint8Array(COPY_SIZE);
  copyRegular(src, dest, 0, options.preserveTimestamps, options.scratch);
}

// Keep only the active directory iterators. entriesOf closes a WASI
// directory handle before returning. Apply read-only modes on the way out.
function openDirectory(src, dest, root) {
  const existing = lookup(dest);
  if (!existing) files.mkdir(dest, 0o777);
  else if (!isDirectory(existing)) refuse("EEXIST");
  else if (contains(root, files.realpath(dest))) rejectSubdirectory(root, dest);
  return { src, dest, created: !existing, entries: files.entriesOf(src)[Symbol.iterator]() };
}

function walk(root, stack, options) {
  while (stack.length) {
    const dir = stack[stack.length - 1];
    const next = dir.entries.next();
    if (next.done) {
      if (dir.created) files.setMode(files.stat(dir.dest), files.stat(dir.src).mode);
      stack.pop();
      continue;
    }
    const [name, node] = next.value;
    const src = slash(dir.src) + name;
    const dest = slash(dir.dest) + name;
    if (isDirectory(node)) stack.push(openDirectory(src, dest, root));
    else if (isLink(node)) copyLink(src, dest, options);
    else if (typeOf(node) === S_IFREG) copyEntry(src, dest, options);
  }
}

function copyDir(src, dest, force, dereference, errorOnExist, verbatimSymlinks, preserveTimestamps) {
  const options = { force, dereference, errorOnExist, verbatimSymlinks, preserveTimestamps };
  const stack = [];
  try {
    const root = files.realpath(src);
    stack.push(openDirectory(textOf(src), textOf(dest), root));
    walk(root, stack, options);
  } catch (reason) {
    filesystemError(reason, "cp", stack.at(-1)?.dest ?? textOf(dest));
  }
}

module.exports = { checkPaths, overrideFile, copyDir };
