// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The synchronous binding uses the guest's environment. Async Process handles remain unavailable.
module.exports.constants = {
  kProcessFlagDetached: 1,
  kProcessFlagWindowsHide: 2,
  kProcessFlagWindowsVerbatimArguments: 4,
};
module.exports.getEnvPairs = () =>
  Object.entries(requireBuiltin.library.process.env).map(([key, value]) => key + "=" + value);
absent(module.exports, ["Process"]);
