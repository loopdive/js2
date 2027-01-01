// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Processes that a program starts: only a host can do that, and here is none that does. */
const { denySpawn } = requireBuiltin.library.internalBinding("process/denial");

module.exports = {
  /** Starts a process; answers `{ pid, kill }`, or the number of an error. */
  startChild: ({ file }) => denySpawn(file),
  /** The same, and waits for its end; answers what `spawnSync` does. */
  runChild: ({ file }) => denySpawn(file),
};
