// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// `process.hrtime` writes its answer here; the module that exports it takes the buffer when it loads.
module.exports.hrtimeBuffer = new Uint32Array(3);
absent(module.exports, ["_rawDebug", "hrtime", "hrtimeBigInt", "setEmitWarningSync"]);
