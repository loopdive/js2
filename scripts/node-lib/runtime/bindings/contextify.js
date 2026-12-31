// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Scripts and contexts of `vm`: js2 has a single global object, and no compiler in the program.
module.exports.constants = {
  measureMemory: { mode: { SUMMARY: 0, DETAILED: 1 }, execution: { DEFAULT: 0, EAGER: 1 } },
};
absent(module.exports, ["ContextifyScript", "compileFunction", "makeContext", "measureMemory"]);
