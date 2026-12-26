// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Defines the standard streams on `process`, each made when the program first reads it: by name, what makes it. */
module.exports = function defineStreams({ library: { process } }, makers) {
  for (const [name, make] of Object.entries(makers)) {
    let stream;
    Object.defineProperty(process, name, { get: () => (stream ??= make()), enumerable: true, configurable: true });
  }
};
