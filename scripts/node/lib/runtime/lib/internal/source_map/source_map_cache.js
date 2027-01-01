// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// As in a Node without --enable-source-maps, which keeps no map of a module.
module.exports.findSourceMap = () => undefined;
module.exports.getSourceMapsSupport = () =>
  Object.freeze({ __proto__: null, enabled: false, nodeModules: false, generatedCode: false });
absent(module.exports, ["getSourceLine", "setSourceMapsSupport", "sourceMapCacheToObject"]);
