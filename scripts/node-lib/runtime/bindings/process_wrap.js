// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// WASI can opt into synchronous self-spawn. An async handle never starts a process.
module.exports.constants = {
  kProcessFlagDetached: 1,
  kProcessFlagWindowsHide: 2,
  kProcessFlagWindowsVerbatimArguments: 4,
};
module.exports.getEnvPairs = () =>
  Object.entries(requireBuiltin.library.process.env).map(([key, value]) => key + "=" + value);

function denySpawn(file) {
  const error = new Error("Access to this API has been restricted. Use --allow-child-process to manage permissions.");
  error.code = "ERR_ACCESS_DENIED";
  error.permission = "ChildProcess";
  error.resource = file;
  throw error;
}
module.exports.denySpawn = denySpawn;

module.exports.Process = class Process {
  // An unstarted handle owns no event-loop resource.
  ref() {}
  unref() {}
  kill() {
    // ProcessWrap has no pid until a spawn succeeds.
    return requireBuiltin.library.internalBinding("uv").UV_ESRCH;
  }
  spawn(file) {
    denySpawn(file);
  }
};
