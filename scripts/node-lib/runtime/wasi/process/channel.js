// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Connects a child process with the one that forked it (`setupChildProcessIpcChannel` in Node's `pre_execution.js`). */
module.exports = function connectWithParent(require) {
  const { env } = require.library.process;
  const descriptor = Number.parseInt(env.NODE_CHANNEL_FD, 10);
  if (!(descriptor >= 0)) return;
  const mode = env.NODE_CHANNEL_SERIALIZATION_MODE || "json";
  delete env.NODE_CHANNEL_FD;
  delete env.NODE_CHANNEL_SERIALIZATION_MODE;
  require("child_process")._forkChild(descriptor, mode);
};
