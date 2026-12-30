// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** What the host started a command with. */
module.exports = function readEnvironment({ library }) {
  const { programArguments, programEnvironment } = library.internalBinding("wasi");
  library.process.argv = programArguments();
  const env = programEnvironment(true);
  // Preview 1 has no memory census. Use only a total the launcher explicitly supplied.
  if (env.JS2_WASI_TOTAL_MEMORY !== undefined) {
    const bytes = Number(env.JS2_WASI_TOTAL_MEMORY);
    if (Number.isSafeInteger(bytes) && bytes > 0) library.totalMemory = bytes;
    delete env.JS2_WASI_TOTAL_MEMORY;
  }
  const executable = env.JS2_WASI_EXEC_PATH;
  if (executable) {
    delete env.JS2_WASI_EXEC_PATH;
    if (env.JS2_WASI_SPAWN_FD === "2147483646") library.spawnDescriptor = Number(env.JS2_WASI_SPAWN_FD);
    delete env.JS2_WASI_SPAWN_FD;
    library.process.execPath = executable;
    library.process.argv[0] = executable;
    library.process.argv0 = executable;
  }
  // Each value is a text, as in the environment of a process.
  library.process.env = new Proxy(env, {
    set(variables, name, value) {
      variables[name] = `${value}`;
      return true;
    },
  });
};
