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
  // Behind the script, which is no entry: it is a module that the program loads.
  setImmediate(() => library.enter(() => {}));

  // Node's in place of js2's own, which the binding keeps for itself.
  library.internalBinding("timers");
  const timers = requireBuiltin("timers");
  globalThis.setTimeout = timers.setTimeout;
  globalThis.setInterval = timers.setInterval;
  globalThis.setImmediate = timers.setImmediate;
  globalThis.clearTimeout = timers.clearTimeout;
  globalThis.clearInterval = timers.clearInterval;
  globalThis.clearImmediate = timers.clearImmediate;
};
