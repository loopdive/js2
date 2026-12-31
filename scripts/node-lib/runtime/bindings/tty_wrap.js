// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Terminals (`src/tty_wrap.cc`), of which js2 knows none: every descriptor answers as one of a file does in Node. */
class TTY {
  constructor(_descriptor, context) {
    Object.assign(context, { errno: -22, code: "EINVAL", message: "invalid argument", syscall: "uv_tty_init" });
  }
}

module.exports = { TTY, isTTY: () => false, UV_TTY_MODE_NORMAL: 0, UV_TTY_MODE_IO: 2, UV_TTY_MODE_RAW_VT: 3 };
