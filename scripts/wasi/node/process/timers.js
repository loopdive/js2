// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
module.exports = function installTimers(requireBuiltin) {
  const { library } = requireBuiltin;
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
