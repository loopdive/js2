// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// js2 has no terminal.
module.exports.isTTY = () => false;
Object.assign(module.exports, { UV_TTY_MODE_NORMAL: 0, UV_TTY_MODE_IO: 2, UV_TTY_MODE_RAW_VT: 3 });
absent(module.exports, ["TTY"]);
