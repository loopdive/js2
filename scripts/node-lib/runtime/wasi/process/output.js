// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * `stdout` and `stderr` of a command, as Node has them where they are files
 * (`lib/internal/bootstrap/switches/is_main_thread.js`): what is written is with the host when the call returns.
 */
module.exports = function defineOutput(requireBuiltin) {
  const { process, defineOnce } = requireBuiltin.library;

  function output(fd) {
    const SyncWriteStream = requireBuiltin("internal/fs/sync_write_stream");
    const stream = new SyncWriteStream(fd, { autoClose: false });
    stream._type = "fs";
    stream._isStdio = true;
    stream.destroySoon = stream.destroy;
    // The descriptor stays open.
    stream._destroy = function (error, callback) {
      callback(error);
      this._undestroy();
      if (!this._writableState.emitClose) process.nextTick(() => this.emit("close"));
    };
    return stream;
  }

  defineOnce(process, "stdout", () => output(1));
  defineOnce(process, "stderr", () => output(2));
};
