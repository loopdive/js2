// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** What the host started a command with. */
module.exports = function readEnvironment({ library }) {
  const { programArguments, programEnvironment } = library.internalBinding("wasi");
  library.process.argv = programArguments();
  // Each value is a text, as in the environment of a process.
  library.process.env = new Proxy(programEnvironment(), {
    set(variables, name, value) {
      variables[name] = `${value}`;
      return true;
    },
  });
};
