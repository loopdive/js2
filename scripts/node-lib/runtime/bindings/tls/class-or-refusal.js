// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
const { library } = requireBuiltin;

/**
 * The class that `load` takes from `binding`. `http2` loads Node's files that need it at once: in a program without a
 * secure connection it is one that nobody can make, and says what is missing. `load` has the name of the binding in
 * its text, by which the build knows what a program needs.
 */
module.exports = (binding, load) =>
  library.hasBinding(binding)
    ? load()
    : class {
        constructor() {
          load();
        }
      };
