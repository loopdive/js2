// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// js2 starts no process.
module.exports.constants = {
  kProcessFlagDetached: 1,
  kProcessFlagWindowsHide: 2,
  kProcessFlagWindowsVerbatimArguments: 4,
};
absent(module.exports, ["Process", "getEnvPairs"]);
