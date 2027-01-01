// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// The directories that tests describe as an object: a text is a file, an object a directory.
import { linkSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

class Fixture {
  constructor(type, content) {
    this.type = type;
    this.content = content;
  }
}
export const fixture = (type, content) => new Fixture(type, content);

const write = {
  file: writeFileSync,
  dir(path, entries) {
    mkdirSync(path, { recursive: true });
    for (const name of Object.keys(entries)) create(join(path, name), entries[name]);
  },
  symlink: (path, target) => symlinkSync(target, path),
  link: (path, target) => linkSync(resolve(dirname(path), target), path),
};
function create(path, content) {
  if (content instanceof Fixture) write[content.type](path, content.content);
  else if (typeof content === "string" || content instanceof Uint8Array) write.file(path, content);
  else write.dir(path, content);
}

// Of the program, which a test may change.
const home = resolve(".tap", "fixtures");
let count = 0;
/** Makes one of its own, below the first working directory as tap does, until `run` is over. */
export function makeDirectory(run, entries = {}) {
  const path = join(home, String(count++));
  run.cleanup(() => rmSync(path, { recursive: true, force: true }));
  create(path, entries);
  return path;
}
