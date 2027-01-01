// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Bridge an accepted stream to a second WASI command. The sender can close its
// handle after Node confirms delivery. The receiver still owns the connection.
const { library } = requireBuiltin;
const { streamBaseState, kReadBytesOrError } = library.internalBinding("stream_wrap");
const { UV_EOF } = library.internalBinding("uv");
module.exports = class Relay {
  #blocked = false;
  constructor(socket, size) {
    this.socket = socket;
    this.buffer = new Uint8Array(size);
  }
  join(peer) {
    this.peer = peer;
    const { socket, buffer } = this;
    socket.retainCopy();
    socket.useUserBuffer(buffer);
    socket.onread = () => {
      const n = streamBaseState[kReadBytesOrError];
      if (n < 0) return peer.finish(n);
      // One packet in flight. READY starts the next read.
      socket.readStop();
      if (peer.receive(buffer.subarray(0, n)) !== n) peer.handleFailure();
    };
    // The local reader can reach EOF while Node queues the handle behind
    // an earlier transfer. No further read event will signal that EOF.
    if (socket.readOutcome !== undefined) peer.finish(socket.readOutcome);
    else socket.readStart();
  }
  flush() {
    if (this.socket.readOutcome === undefined) this.socket.readStart();
  }
  get receiveCapacity() {
    return this.#blocked ? 0 : this.buffer.byteLength;
  }
  receive(bytes) {
    const status = this.socket.writeBuffer(null, bytes);
    if (typeof status === "number") {
      if (status < 0) this.peer.handleFailure();
      return;
    }
    this.#blocked = true;
    status.oncomplete = (error) => {
      this.#blocked = false;
      if (error) this.peer.handleFailure();
      else this.peer.flush();
    };
  }
  finish(status) {
    if (status === UV_EOF) this.socket.shutdown({});
    else this.socket.reset();
  }
  fail() {
    this.socket.readStop();
    this.socket.releaseCopy();
  }
};
