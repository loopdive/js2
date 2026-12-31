// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** `stdin` of a command: a stream over the descriptor that the host opened, which stays open. */
module.exports = function inputs(requireBuiltin) {
  const { process, internalBinding } = requireBuiltin.library;

  function stdin() {
    const { fstatSync, read: readFile } = requireBuiltin("fs");
    const { ReadStream } = requireBuiltin("internal/fs/streams");
    const { watch } = internalBinding("net/readiness");
    const { setHandleActive } = internalBinding("timers");
    /** Reads once something is there: the program goes on until then. */
    const read = (fd, buffer, offset, length, position, callback) => {
      const ready = watch(fd, () => {
        ready.end();
        setHandleActive(ready, false);
        readFile(fd, buffer, offset, length, position, callback);
      });
      ready.wait(true, false);
      setHandleActive(ready, true);
    };
    // Node's stream over a pipe closes at the end, that over a file does not.
    const autoClose = !fstatSync(0).isFile();
    const close = (fd, callback) => process.nextTick(callback);
    const stream = new ReadStream(null, { fd: 0, autoClose, fs: { read, close } });
    stream.fd = 0;
    return stream;
  }

  return { stdin };
};
