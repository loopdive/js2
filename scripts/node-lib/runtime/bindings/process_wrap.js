// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The host grants synchronous and asynchronous re-execution separately.
module.exports.constants = {
  kProcessFlagDetached: 1,
  kProcessFlagWindowsHide: 2,
  kProcessFlagWindowsVerbatimArguments: 4,
};
module.exports.getEnvPairs = () =>
  Object.entries(requireBuiltin.library.process.env).map(([key, value]) => key + "=" + value);

function denySpawn(file) {
  const error = new Error("Access to this API has been restricted. Use --allow-child-process to manage permissions.");
  error.code = "ERR_ACCESS_DENIED";
  error.permission = "ChildProcess";
  error.resource = file;
  throw error;
}
module.exports.denySpawn = denySpawn;

module.exports.Process = class Process {
  #timer;
  #id;
  #exchange;
  ref() {
    this.#timer?.ref();
  }
  unref() {
    this.#timer?.unref();
  }
  close() {
    if (this.#timer) requireBuiltin("timers").clearInterval(this.#timer);
    this.#id = undefined;
    this.#timer = undefined;
  }
  kill(number) {
    const { library } = requireBuiltin;
    if (this.#id === undefined) return library.internalBinding("uv").UV_ESRCH;
    const signals = library.internalBinding("constants").os.signals;
    const signal = number === 0 ? 0 : Object.keys(signals).find((key) => signals[key] === number);
    return this.#exchange({ op: "kill", id: this.#id, signal }).error;
  }
  spawn(file, args, cwd, envPairs, stdio, flags, uid, gid) {
    const { library } = requireBuiltin;
    if (
      library.spawnDescriptor === undefined ||
      (cwd != null && typeof cwd !== "string") ||
      uid != null ||
      gid != null ||
      flags & module.exports.constants.kProcessFlagDetached ||
      stdio.length < 3 ||
      stdio.length > 32
    )
      denySpawn(file);
    const ipc = stdio.some((s) => s.ipc);
    const streams = stdio.map((s, i) => {
      if (s.type === "ignore" || (i >= 3 && s.ipc)) return "ignore";
      if (s.type === "pipe" && !s.ipc) return "pipe";
      if (i < 3 && (s.type === "fd" || s.type === "inherit") && s.fd === i) return "inherit";
      denySpawn(file);
    });
    this.#exchange = library.internalBinding("spawn_sync").exchange;
    const result = this.#exchange({
      op: "start",
      file,
      args: args.map(String),
      cwd: cwd ?? undefined,
      envPairs,
      streams,
      ipc,
    });
    if (result.error) return result.error;
    this.pid = result.pid;
    this.#id = result.id;
    // Node's own interval preserves async context and participates in ref/unref and beforeExit.
    const channel =
      !ipc && !streams.includes("pipe") && library.familyDescriptor === undefined
        ? undefined
        : library.internalBinding("spawn_sync").child(result.id, stdio);
    const { setInterval } = requireBuiltin("timers");
    this.#timer = setInterval(() => {
      channel?.poll();
      const reply = this.#exchange({ op: "poll", id: this.#id });
      if (reply.pending) return;
      channel?.end();
      this.close();
      // poll() may just have queued the child's last read on a StreamHandle.
      // Report exit on the same completion queue, behind those reads.
      library.internalBinding("timers").complete(() => this.onexit(reply.status, reply.signal));
    }, 5);
    return 0;
  }
};
