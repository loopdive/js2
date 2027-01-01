// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// js2 resolves the modules of a program when it compiles it, so none can load another one while it runs.
class Module {
  constructor() {
    requireBuiltin.library.missing("new Module() of node:module");
  }
}
module.exports.Module = Module;
Module.Module = Module;
absent(module.exports, ["wrapModuleLoad"]);
absent(Module, [
  "_debug",
  "_findPath",
  "_load",
  "_preloadModules",
  "_readPackage",
  "_resolveFilename",
  "_resolveLookupPaths",
  "_stat",
  "createRequire",
  "registerHooks",
  "runMain",
  "syncBuiltinESMExports",
]);
absentValues(Module, ["_cache", "_extensions", "_pathCache"]);
absent(Module.prototype, ["_compile", "load", "require"]);
Module.wrapper = ["(function (exports, require, module, __filename, __dirname) { ", "\n});"];
Module.wrap = (script) => `${Module.wrapper[0]}${script}${Module.wrapper[1]}`;

// As `BuiltinModule` of internal/bootstrap/realm tells them apart, which needs the binding `builtins`.
const onlyWithScheme = ["sea", "sqlite", "test", "test/reporters"];
const experimental = ["quic", "stream/iter", "zlib/iter"];
const publicIds = requireBuiltin.library.builtinIds.filter(
  (id) => !id.startsWith("internal/") && !experimental.includes(id),
);
const names = publicIds.filter((id) => !onlyWithScheme.includes(id));
Module.builtinModules = Object.freeze([
  ...names,
  ...publicIds.filter((id) => onlyWithScheme.includes(id)).map((id) => `node:${id}`),
]);
Module.isBuiltin = (id) =>
  names.includes(id) || (typeof id === "string" && id.startsWith("node:") && publicIds.includes(id.slice(5)));

const { process } = requireBuiltin.library;
const path = requireBuiltin("path");
if (requireBuiltin.library.commonJsCache)
  Object.defineProperty(Module, "_cache", {
    value: requireBuiltin.library.commonJsCache,
    writable: true,
    configurable: true,
    enumerable: true,
  });
Module._nodeModulePaths = (from) => {
  const paths = [];
  let dir = path.resolve(from);
  for (;;) {
    if (path.basename(dir) !== "node_modules") paths.push(path.join(dir, "node_modules"));
    if (dir === "/") return paths;
    dir = path.dirname(dir);
  }
};
Module._initPaths = () => {
  const env = process.env;
  const paths = (env.NODE_PATH || "").split(":").filter(Boolean);
  if (env.HOME) paths.push(path.resolve(env.HOME, ".node_modules"), path.resolve(env.HOME, ".node_libraries"));
  paths.push(path.resolve(process.execPath, "../..", "lib/node"));
  requireBuiltin.library.globalPaths = paths;
  Module.globalPaths = paths.slice();
};
Module._initPaths();
