// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// `fs.opendir` (`src/node_dir.cc`): what was in the directory when it was opened, a few entries at a time.
const { answer, encoded, listDirectory } = requireBuiltin.library.internalBinding("fs/answers");

class DirHandle {
  constructor(path) {
    this.path = path;
    this.entries = listDirectory(path);
  }
  /** Names and types in turn, or null at the end. */
  read(encoding, count, ...args) {
    return answer(args, "scandir", [this.path], () => {
      const entries = this.entries.splice(0, count);
      return entries.length === 0 ? null : entries.flatMap(([name, type]) => [encoded(name, encoding), type]);
    });
  }
  close(...args) {
    return answer(args, "closedir", [], () => {});
  }
}

const opendir = (path, encoding, ...args) => answer(args, "opendir", [path], () => new DirHandle(path));
Object.assign(module.exports, { opendir, opendirSync: opendir });
