// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** A child process as Node's `child_process` has it (`src/process_wrap.cc`). */
const { library } = requireBuiltin;
const { HandleWrap } = library.internalBinding("handle_wrap");
const { startChild } = library.internalBinding("process/children");
const { UV_EINVAL, UV_ESRCH } = library.internalBinding("uv");

module.exports.constants = {
  kProcessFlagDetached: 1,
  kProcessFlagWindowsHide: 2,
  kProcessFlagWindowsVerbatimArguments: 4,
};
module.exports.getEnvPairs = () => Object.entries(library.process.env).map(([key, value]) => key + "=" + value);

module.exports.Process = class Process extends HandleWrap {
  /** The process while it runs. */
  #child;

  spawn(file, args, cwd, envPairs, stdio, flags, uid, gid) {
    if (this.#child !== undefined) return UV_EINVAL;
    const isDetached = (flags & module.exports.constants.kProcessFlagDetached) !== 0;
    const child = startChild({ file, args, cwd, envPairs, stdio, isDetached, uid, gid }, (status, signal) => {
      this.#child = undefined;
      this.setActive(false);
      this.report("onexit", status ?? 0, signal ?? "");
    });
    if (typeof child === "number") return child;
    this.#child = child;
    this.pid = child.pid;
    this.setActive(true);
    return 0;
  }
  kill(signal) {
    return this.#child === undefined ? UV_ESRCH : this.#child.kill(signal);
  }
};
