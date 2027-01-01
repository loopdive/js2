// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Filesystem operations of the Node test runner for written-modules.js.
module.exports = function writtenFs(requireBuiltin) {
  const { library } = requireBuiltin;
  const files = library.internalBinding("fs/files");
  const { isDirectory, typeOf } = library.internalBinding("fs/nodes");
  const { S_IFREG, O_RDONLY } = library.internalBinding("constants").fs;
  function stat(name) {
    try {
      return files.stat(name, true);
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    }
  }
  return {
    path: requireBuiltin("path"),
    read: (file) => library.internalBinding("fs").readFileUtf8(file, O_RDONLY),
    exact(name) {
      const node = stat(name);
      return node && typeOf(node) === S_IFREG ? files.realpath(name) : undefined;
    },
    isDirectory(name) {
      const node = stat(name);
      return node && isDirectory(node);
    },
    missing: (what) => library.missing(what),
  };
};
