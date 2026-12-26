// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** What the host started a command with. */
module.exports = function readEnvironment({ library }) {
  const { programArguments, programEnvironment } = library.internalBinding("wasi");
  library.process.argv = programArguments();
  library.process.env = programEnvironment();
  /** The member `name`, which `make` gives its value at the first read. */
  library.defineOnce = (object, name, make) => {
    let value;
    Object.defineProperty(object, name, { get: () => (value ??= make()), enumerable: true, configurable: true });
  };
};
