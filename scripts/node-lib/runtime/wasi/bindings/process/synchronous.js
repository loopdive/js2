// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Waits for a child process while the program stands still (`SyncProcessRunner` in Node's `src/spawn_sync.cc`). */
const { library } = requireBuiltin;
const { waitOnlyFor, KIND, Wait } = library.internalBinding("net/readiness");
const { FAILED, readOnce, writeOnce } = library.internalBinding("net/transfer");
const { getLibuvNow } = library.internalBinding("timers");
const { UV_ENOBUFS, UV_ETIMEDOUT } = library.internalBinding("uv");
const { BYTES, BYTES_SIZE, decode, fd_close, loadBytes, storeBytes } = library.internalBinding("wasi");

const SIGTERM = 15;

class Stream {
  isOpen = true;
  /** `move` moves what is there now; answers whether the stream is done. */
  constructor(descriptor, kind, move) {
    this.wait = new Wait(descriptor, kind, () => {
      // Another one that was ready at the same time can have closed it.
      if (this.isOpen && move()) this.close();
    });
  }
  close() {
    if (this.isOpen) fd_close(this.wait.descriptor);
    this.isOpen = false;
  }
}
/** Hands each part that comes to `take`, until the end. */
const reader = (descriptor, take) =>
  new Stream(descriptor, KIND.read, () => {
    const size = readOnce(descriptor);
    if (size > 0) take(loadBytes(BYTES, size));
    return size === 0 || size === FAILED;
  });
/** Gives `bytes` to the descriptor, and ends it. */
function writer(descriptor, bytes) {
  let written = 0;
  return new Stream(descriptor, KIND.write, () => {
    const length = Math.min(bytes.length - written, BYTES_SIZE);
    if (length === 0) return true;
    storeBytes(BYTES, bytes, written, length);
    const size = writeOnce(descriptor, length);
    if (size > 0) written += size;
    return size === FAILED || written === bytes.length;
  });
}
const bytesOf = ({ buffer, byteOffset, byteLength }) => new Uint8Array(buffer, byteOffset, byteLength);

/** `pipes` are those of `stdio`, each with its descriptor; that of `ending` tells how the process ended. */
module.exports.waitForEnd = function waitForEnd({ stdio, timeout, maxBuffer, killSignal }, pipes, ending, kill) {
  const { Buffer } = requireBuiltin("buffer");
  const deadline = timeout > 0 ? getLibuvNow() + timeout : Infinity;
  let error;
  const stop = (reason) => {
    error = reason;
    for (const stream of streams) stream.close();
    kill(killSignal || SIGTERM);
  };
  const received = new Map();
  const streams = pipes.map(({ index, descriptor }) => {
    const { readable, input } = stdio[index];
    if (readable) return writer(descriptor, input ? bytesOf(input) : new Uint8Array(0));
    const parts = [];
    received.set(index, parts);
    let room = maxBuffer > 0 ? maxBuffer : Infinity;
    return reader(descriptor, (bytes) => {
      // As in Node the part that is too much is there too.
      parts.push(bytes);
      room -= bytes.length;
      if (room < 0) stop(UV_ENOBUFS);
    });
  });
  let end = "";
  const all = [...streams, reader(ending, (bytes) => (end += decode(bytes)))];
  for (;;) {
    const waits = all.filter(({ isOpen }) => isOpen).map(({ wait }) => wait);
    if (waits.length === 0) break;
    const rest = error === undefined ? deadline - getLibuvNow() : Infinity;
    if (rest <= 0) stop(UV_ETIMEDOUT);
    else for (const wait of waitOnlyFor(waits, rest)) wait.onReady();
  }
  const output = stdio.map((_, index) => (received.has(index) ? Buffer.concat(received.get(index)) : null));
  return { ...JSON.parse(end), output, ...(error === undefined ? {} : { error }) };
};
