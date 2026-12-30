// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's lib/internal/modules/helpers.js builds and freezes the public constants.
module.exports.compileCacheStatus = ["FAILED", "ENABLED", "ALREADY_ENABLED", "DISABLED"];
module.exports.cachedCodeTypes = {
  __proto__: null,
  kCommonJS: 0,
  kESM: 1,
  kStrippedTypeScript: 2,
  kTransformedTypeScript: 3,
  kTransformedTypeScriptWithSourceMaps: 4,
};
absent(module.exports, [
  "enableCompileCache",
  "getCompileCacheDir",
  "flushCompileCache",
  "getCompileCacheEntry",
  "saveCompileCacheEntry",
  "getNearestParentPackageJSON",
  "getPackageScopeConfig",
  "getPackageType",
  "readPackageJSON",
]);

// Node's public registry describes the target release, independently of the files a program links.
module.exports.initialize = (Module, ids) => {
  const { process } = requireBuiltin.library;
  const path = requireBuiltin("path");
  const names = [],
    scheme = [];
  for (const id of ids) {
    if (id.startsWith("internal/") || id === "quic" || id === "stream/iter" || id === "zlib/iter") continue;
    if (id === "sea" || id === "sqlite" || id === "test" || id === "test/reporters") scheme.push("node:" + id);
    else names.push(id);
  }
  Module.Module = Module;
  if (requireBuiltin.library.commonJsCache)
    Object.defineProperty(Module, "_cache", {
      value: requireBuiltin.library.commonJsCache,
      writable: true,
      configurable: true,
      enumerable: true,
    });
  const builtins = (Module.builtinModules = Object.freeze(names.concat(scheme)));
  Module.isBuiltin = (id) =>
    typeof id === "string" && (builtins.includes(id) || (id.startsWith("node:") && names.includes(id.slice(5))));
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
};
