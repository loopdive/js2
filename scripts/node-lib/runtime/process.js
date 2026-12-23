// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * The `process` that Node's own modules see. The build names `cwd`: a js2 program has no working directory. The other
 * methods those modules call go to `gaps` and throw.
 */
module.exports = function createProcess(gaps, cwd) {
  const process = {
    platform: "linux",
    arch: "x64",
    // No `openssl`, `amaro` or `inspector`: js2 has none of them.
    versions: { node: "24.24.0" },
    env: {},
    cwd() {
      return cwd;
    },
  };
  for (const name of ["binding", "emit", "emitWarning", "exit", "hrtime", "listenerCount", "nextTick", "on"])
    process[name] = () => {
      gaps.push(`process.${name}`);
      throw new Error(`js2 does not provide process.${name}`);
    };
  return process;
};
