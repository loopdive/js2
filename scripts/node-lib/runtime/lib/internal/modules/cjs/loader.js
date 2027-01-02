// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
const { library } = requireBuiltin;
// js2 resolves the modules of a program when it compiles it. While it runs, it loads only those and texts of its own.
const Module = library.hasBinding("modules/texts")
  ? library.internalBinding("modules/texts").Module
  : class Module {
      constructor() {
        library.missing("new Module() of node:module");
      }
    };
const lacks = (object, members) =>
  absent(
    object,
    members.filter((name) => !(name in object)),
  );
module.exports.Module = Module;
Module.Module = Module;
absent(module.exports, ["wrapModuleLoad"]);
lacks(Module, [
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
lacks(Module.prototype, ["_compile", "load", "require"]);
Module.wrapper = ["(function (exports, require, module, __filename, __dirname) { ", "\n});"];
Module.wrap = (script) => `${Module.wrapper[0]}${script}${Module.wrapper[1]}`;

const { builtinModules, publicId } = library.internalBinding("modules/builtin-names");
Module.builtinModules = Object.freeze(builtinModules);
Module.isBuiltin = (id) => publicId(id) !== undefined;
