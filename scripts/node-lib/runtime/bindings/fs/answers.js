// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** How `fs.js` and `fs_dir.js` give an operation on `files.js` its outcome (`FSReqBase` in `src/node_file.cc`). */
const files = requireBuiltin.library.internalBinding("fs/files");
const nodes = requireBuiltin.library.internalBinding("fs/nodes");
const { UV_DIRENT_FILE, UV_DIRENT_DIR, UV_DIRENT_LINK, UV_DIRENT_SOCKET } =
  requireBuiltin.library.internalBinding("constants").fs;

// Without a resource stack there is only Node's oncomplete slot to carry.
const resources = requireBuiltin.library.builtins?.["internal/async_hooks"]
  ? requireBuiltin.library.internalBinding("fs/requests")
  : undefined;
const FSReqCallback = resources?.FSReqCallback ?? class FSReqCallback {};
const complete =
  resources?.complete ?? ((_, finish) => requireBuiltin.library.internalBinding("timers").complete(finish));
const withResolvers = Promise.withResolvers.bind(Promise);
/** Stands for the request where Node's functions want a promise. */
const kUsePromises = Symbol("fs_use_promises_symbol");
// Node passes its request at or near the end, after paths and modes.
function requestOf(args) {
  for (let i = args.length - 1; i >= 0; i--) {
    const arg = args[i];
    if (arg === kUsePromises || (typeof arg === "object" && arg instanceof FSReqCallback)) return arg;
  }
}

function systemError(code, syscall, path, dest) {
  const { UVException } = requireBuiltin("internal/errors");
  const errno = requireBuiltin.library.internalBinding("uv")[`UV_${code}`];
  return new UVException({ errno, syscall, path, dest });
}

/**
 * Runs `work` and gives its outcome the way `args` ask for: at once, or later as a promise or to a callback. An error
 * names the call `syscall` and `paths`.
 */
function answer(args, syscall, paths, work) {
  const target = requestOf(args);
  const pending = target === kUsePromises ? withResolvers() : undefined;
  const request = pending && resources ? new resources.FSReqPromise(pending.promise) : target;
  let error = null;
  let value;
  try {
    value = work();
  } catch (reason) {
    if (!(reason instanceof nodes.Refusal)) throw reason;
    error = systemError(reason.code, syscall, ...paths.map(nodes.textOf));
  }
  if (request === undefined) {
    if (error) throw error;
    return value;
  }
  return deliver(request, pending, error, value);
}

function deliver(request, pending, error, value) {
  complete(request, () => {
    if (pending) return error ? pending.reject(error) : pending.resolve(value);
    if (value === undefined) request.oncomplete(error);
    else request.oncomplete(error, value);
  });
  return pending?.promise;
}

/** The name or path `text` in the encoding that a caller of `fs` asked for. */
function encoded(text, encoding) {
  if (encoding === undefined || encoding === "utf8" || encoding === "utf-8") return text;
  const bytes = requireBuiltin("buffer").Buffer.from(text);
  return encoding === "buffer" ? bytes : bytes.toString(encoding);
}

const DIRENT_TYPES = new Map([
  [nodes.directoryTypes.S_IFDIR, UV_DIRENT_DIR],
  [nodes.directoryTypes.S_IFLNK, UV_DIRENT_LINK],
  [nodes.directoryTypes.S_IFSOCK, UV_DIRENT_SOCKET],
]);
/** The names and the types of what is in the directory `path`. */
const listDirectory = (path) =>
  [...files.entriesOf(path)].map(([name, node]) => [name, DIRENT_TYPES.get(nodes.typeOf(node)) ?? UV_DIRENT_FILE]);

module.exports = { FSReqCallback, kUsePromises, systemError, answer, encoded, listDirectory };
