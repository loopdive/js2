// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** `stdin` of a command: a stream over the descriptor that the host opened, which stays open. */
const LONGEST = 2 ** 31 - 1;

module.exports = function defineInput(requireBuiltin) {
  const { process, defineOnce, internalBinding } = requireBuiltin.library;

  function input() {
    const { fstatSync, read: readFile } = requireBuiltin("fs");
    const { ReadStream } = requireBuiltin("internal/fs/streams");
    const { watch } = internalBinding("net/readiness");
    /** Reads once something is there: the program goes on until then. */
    const read = (fd, buffer, offset, length, position, callback) => {
      const waiting = setInterval(() => {}, LONGEST);
      const ready = watch(fd, () => {
        ready.end();
        clearInterval(waiting);
        readFile(fd, buffer, offset, length, position, callback);
      });
      ready.wait(true, false);
    };
    // Node's stream over a pipe closes at the end, that over a file does not.
    const autoClose = !fstatSync(0).isFile();
    const close = (fd, callback) => process.nextTick(callback);
    const stream = new ReadStream(null, { fd: 0, autoClose, fs: { read, close } });
    stream.fd = 0;
    return stream;
  }

  defineOnce(process, "stdin", input);
};
