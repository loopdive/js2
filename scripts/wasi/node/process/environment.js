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
    if (env.JS2_WASI_TCP_FD === "2147483646") library.familyDescriptor = Number(env.JS2_WASI_TCP_FD);
    if (env.JS2_WASI_IPC_FD === "2147483646") library.ipcDescriptor = Number(env.JS2_WASI_IPC_FD);
    if (library.ipcDescriptor !== undefined && env.JS2_WASI_PIPES)
      library.extraPipes = new Map(env.JS2_WASI_PIPES.split(",").map((fd) => [Number(fd), []]));
    delete env.JS2_WASI_PIPES;
    delete env.JS2_WASI_IPC_FD;
    delete env.JS2_WASI_TCP_FD;
    delete env.JS2_WASI_SPAWN_FD;
    library.process.execPath = executable;
    library.process.argv[0] = executable;
    library.process.argv0 = executable;
    if (env.JS2_WASI_CWD !== undefined) {
      library.cwd = env.JS2_WASI_CWD;
      delete env.JS2_WASI_CWD;
    }
    if (env.JS2_WASI_EXEC_ARGV !== undefined) {
      library.process.execArgv = JSON.parse(env.JS2_WASI_EXEC_ARGV);
      delete env.JS2_WASI_EXEC_ARGV;
    }
    if (env.JS2_WASI_EVAL !== undefined) {
      const { cwd, execArgv, noWarnings } = JSON.parse(env.JS2_WASI_EVAL);
      delete env.JS2_WASI_EVAL;
      library.cwd = cwd;
      library.process.execArgv = execArgv;
      library.process._eval = execArgv[execArgv.length - 1];
      library.process.argv.splice(1, 1);
      if (noWarnings || execArgv.slice(0, -2).includes("--no-warnings")) {
        library.process.noProcessWarnings = true;
        library.optionValues = { ...library.optionValues, "--warnings": false };
      }
    }
  }
  // Each value is a text, as in the environment of a process.
  library.process.env = new Proxy(env, {
    set(variables, name, value) {
      variables[name] = `${value}`;
      return true;
    },
  });
};
