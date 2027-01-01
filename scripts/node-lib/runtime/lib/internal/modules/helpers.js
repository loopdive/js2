// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// js2 stores no compiled code of modules: as in a Node with NODE_DISABLE_COMPILE_CACHE.
const compileCacheStatus = Object.freeze({ __proto__: null, FAILED: 0, ENABLED: 1, ALREADY_ENABLED: 2, DISABLED: 3 });
module.exports.constants = Object.freeze({ __proto__: null, compileCacheStatus });
module.exports.enableCompileCache = () => ({ status: compileCacheStatus.DISABLED });
module.exports.flushCompileCache = () => {};
module.exports.getCompileCacheDir = () => undefined;
absent(module.exports, [
  "addBuiltinLibsToObject",
  "assertBufferSource",
  "getBuiltinModule",
  "getRequireStack",
  "loadBuiltinModule",
  "makeRequireFunction",
  "urlToFilename",
]);
