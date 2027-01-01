// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Waits for a child process while the program stands still (`SyncProcessRunner` in Node's `src/spawn_sync.cc`). */
const { library } = requireBuiltin;
const { waitOnlyFor, KIND, Wait } = library.internalBinding("net/readiness");
const { FAILED, readOnce, writeOnce } = library.internalBinding("net/transfer");
const { getLibuvNow } = library.internalBinding("timers");
const { UV_ENOBUFS, UV_EPIPE, UV_ETIMEDOUT } = library.internalBinding("uv");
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

/** The pipes of a child until they and the child have ended. */
class Run {
  #error;
  /** How many bytes all pipes together may still bring. */
  #room;
  #streams;
  #received = new Map();
  /** Tells how the child ended. */
  #ending;
  #end = "";
  #kill;
  constructor({ stdio, maxBuffer, killSignal }, pipes, ending, kill) {
    this.#room = maxBuffer > 0 ? maxBuffer : Infinity;
    this.#kill = () => kill(killSignal || SIGTERM);
    this.#streams = pipes.map(({ index, descriptor }) => {
      const { readable, input } = stdio[index];
      return readable
        ? writer(descriptor, input ? bytesOf(input) : new Uint8Array(0))
        : this.#capture(index, descriptor);
    });
    this.#ending = reader(ending, (bytes) => (this.#end += decode(bytes)));
  }
  #capture(index, descriptor) {
    const parts = [];
    this.#received.set(index, parts);
    return reader(descriptor, (bytes) => {
      // As in Node the part that is too much is there too.
      parts.push(bytes);
      this.#room -= bytes.length;
      if (this.#room < 0) this.#stop(UV_ENOBUFS);
    });
  }
  #stop(reason) {
    this.#error = reason;
    for (const stream of this.#streams) stream.close();
    this.#kill();
  }
  /** Goes on until all has ended; at `deadline` it stops the child. */
  finish(deadline) {
    for (;;) {
      const waits = [...this.#streams, this.#ending].filter(({ isOpen }) => isOpen).map(({ wait }) => wait);
      if (waits.length === 0) return;
      const rest = this.#error === undefined ? deadline - getLibuvNow() : Infinity;
      if (rest <= 0) this.#stop(UV_ETIMEDOUT);
      else for (const wait of waitOnlyFor(waits, rest)) wait.onReady();
    }
  }
  /** `count` is that of the child's streams. */
  result(count) {
    const { Buffer } = requireBuiltin("buffer");
    const { status, signal, leftInput } = JSON.parse(this.#end);
    const error = this.#error ?? (leftInput ? UV_EPIPE : undefined);
    const output = Array.from({ length: count }, (_, index) =>
      this.#received.has(index) ? Buffer.concat(this.#received.get(index)) : null,
    );
    return { status, signal, output, ...(error === undefined ? {} : { error }) };
  }
}

/** `pipes` are those of `stdio`, each with its descriptor; that of `ending` tells how the process ended. */
module.exports.waitForEnd = function waitForEnd(options, pipes, ending, kill) {
  const deadline = options.timeout > 0 ? getLibuvNow() + options.timeout : Infinity;
  const run = new Run(options, pipes, ending, kill);
  run.finish(deadline);
  return run.result(options.stdio.length);
};
