// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
const { runChild } = requireBuiltin.library.internalBinding("process/children");
// Node's child_process has already validated arguments and normalized stdio and environment.
module.exports.spawn = runChild;
