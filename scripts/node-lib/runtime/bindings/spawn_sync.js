// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// js2 starts no process.
module.exports.spawn = (options) => {
  const { denySpawn } = requireBuiltin.library.internalBinding("process_wrap");
  denySpawn(options.file);
};
