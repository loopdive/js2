// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// js2 resolves the modules of a program when it compiles it, so none can load another one while it runs.
class Module {}
absent(Module, ["_load", "_nodeModulePaths", "_resolveFilename", "isBuiltin"]);
absentValues(Module, ["_cache"]);
module.exports.Module = Module;
absent(module.exports, ["wrapModuleLoad"]);
