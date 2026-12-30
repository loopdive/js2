// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * The run of a command that has Node's `process`: each callback of a timer is an entry into the program, with the queues
 * and the errors of Node, and `beforeExit` and `exit` come when nothing is left to do. `createEntry` is `entry.js`.
 */
module.exports = function watchEnd(requireBuiltin, createEntry) {
  const { library } = requireBuiltin;
  const { exitCommand, encode, writeBytes } = library.internalBinding("wasi");
  createEntry(requireBuiltin, (code, ...errors) => {
    try {
      const { inspect } = requireBuiltin("internal/util/inspect");
      for (const error of errors) writeBytes(2, encode(`${inspect(error)}\n`));
    } finally {
      exitCommand(code);
    }
  });
  if (library.ipcDescriptor !== undefined && library.process.env.NODE_CHANNEL_FD) {
    const { env } = library.process;
    const fd = Number(env.NODE_CHANNEL_FD);
    library.ipcFd = fd;
    const mode = env.NODE_CHANNEL_SERIALIZATION_MODE;
    delete env.NODE_CHANNEL_FD;
    delete env.NODE_CHANNEL_SERIALIZATION_MODE;
    requireBuiltin("child_process")._forkChild(fd, mode);
    if (env.NODE_UNIQUE_ID) {
      requireBuiltin("cluster")._setupWorker();
      delete env.NODE_UNIQUE_ID;
    }
  }
  // Behind the script, which is no entry: it is a module that the program loads.
  setImmediate(() => library.enter(() => {}));
};
