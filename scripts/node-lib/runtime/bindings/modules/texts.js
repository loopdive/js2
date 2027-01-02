// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
const { basename, dirname, join, resolve } = requireBuiltin("path");
const { validateString } = requireBuiltin("internal/validators");

const parentOf = new WeakMap();

/**
 * Node's `Module` for a program that loads modules from texts of its own. `src/resolve/module-texts.ts` adds `_compile` and
 * `_load`: what runs a text, and the modules that it may require, are the program's.
 */
function Module(id = "", parent) {
  this.id = id;
  this.path = dirname(id);
  this.exports = {};
  this.filename = null;
  this.loaded = false;
  this.children = [];
  parentOf.set(this, parent);
  parent?.children?.push(this);
}
Object.defineProperty(Module.prototype, "parent", {
  get() {
    return parentOf.get(this);
  },
  set(parent) {
    parentOf.set(this, parent);
  },
});

Module._nodeModulePaths = (from) => {
  const paths = [];
  for (let folder = resolve(from); ; folder = dirname(folder)) {
    if (basename(folder) !== "node_modules") paths.push(join(folder, "node_modules"));
    if (folder === "/") return paths;
  }
};

Module.prototype.require = function (id) {
  validateString(id, "id");
  return Module._load(id, this, false);
};

module.exports.Module = Module;
