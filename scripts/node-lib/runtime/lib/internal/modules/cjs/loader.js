// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// js2 resolves the modules of a program when it compiles it, so none can load another one while it runs.
class Module {}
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
  "_resolveFilename",
  "_resolveLookupPaths",
  "createRequire",
  "registerHooks",
  "runMain",
  "syncBuiltinESMExports",
]);
absentValues(Module, ["_cache", "_extensions", "_pathCache", "globalPaths"]);
absent(Module.prototype, ["_compile", "load", "require"]);

// As `BuiltinModule` of internal/bootstrap/realm tells them apart, which needs the binding `builtins`.
const onlyWithScheme = ["quic", "sea", "sqlite", "test", "test/reporters"];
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
