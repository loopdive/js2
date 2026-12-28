// Expose the reactor as a request-local descriptor. A write advances the
// C parser and the next read takes exactly that chunk's callback records.
import llhttp from "./llhttp.wasm";
import { createServer as serve } from "./base.js";

function parser() {
  function unused() {
    throw new Error("Unexpected stdio from llhttp");
  }
  const p = new WebAssembly.Instance(llhttp, {
    wasi_snapshot_preview1: {
      fd_read: unused,
      fd_write: unused,
      proc_exit(code) {
        throw new Error("llhttp exited with " + code);
      },
    },
  }).exports;
  p._start();
  const input = new Uint8Array(p.memory.buffer, p.buffer(), 65536);
  const output = new Uint8Array(p.memory.buffer, p.events(), 65536);
  let pending;
  let parsed;
  return {
    fd: 5,
    reset() {
      p.reset();
      parsed = false;
      pending = undefined;
    },
    write(bytes) {
      if (pending !== undefined) throw new Error("Unread llhttp callback data");
      input.set(bytes);
      const n = p.parse(bytes.length);
      if (n < 0) throw new Error("llhttp error " + -n);
      if (n > output.length || n % 12) throw new Error("Invalid callback length");
      pending = output.subarray(0, n);
      parsed = true;
    },
    read(target) {
      if (!pending) throw new Error("Unexpected llhttp read");
      const size = pending.length;
      target.set(pending);
      pending = undefined;
      return size;
    },
    finish() {
      if (!parsed || pending || p.finish() !== 0) throw new Error("Incomplete or unused llhttp parser");
    },
  };
}

export const createServer = (module) => serve(module, parser);
