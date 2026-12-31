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
  "_initPaths",
  "_load",
  "_nodeModulePaths",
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
absentValues(Module, ["_cache", "_extensions", "_pathCache", "globalPaths"]);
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
