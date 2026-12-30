// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The servers and connections of the lean `http` in a WASI command, on the sockets of its host (`net/outside.js`).
const { encode, BYTES_SIZE } = internalBinding("wasi");
const { listenOutside } = internalBinding("net/outside");
const { setActive } = requireBuiltin("lean/http/timers");
const { bytesOf } = requireBuiltin("lean/http/bytes");
const { enter, later } = requireBuiltin("lean/http/jobs");

/** What keeps the program going: servers that listen, and connections. */
let active = 0;
function count(difference) {
  active += difference;
  setActive(active > 0);
}

/** The program's end of a socket, as `net/outside.js` calls it. */
class End {
  #socket;
  #connection;
  /** Bytes that the host has not taken yet. */
  #waiting;

  constructor(server) {
    count(1);
    enter(() => {
      // WASI does not say who the client is.
      this.#connection = server.accept("127.0.0.1", 0);
      this.#connection.outside = this;
    });
  }
  get receiveCapacity() {
    return this.#connection.hasSpace() ? BYTES_SIZE : 0;
  }
  join(socket) {
    this.#socket = socket;
  }
  receive(bytes) {
    enter(() => this.#connection.receive(bytesOf(bytes)));
  }
  finish() {
    enter(() => this.#connection.receiveEnd());
  }
  /** Hands the host what is there, as far as it takes it. */
  flush() {
    const connection = this.#connection;
    if (this.#socket.isClosing) return;
    this.#send();
    if (this.#waiting === undefined) {
      connection.isHostReady = true;
      const output = connection.take();
      if (output !== "") this.#waiting = encode(output, "latin1");
      this.#send();
    }
    connection.isHostReady = this.#waiting === undefined;
    // It may have room again for what the client sends.
    if (!connection.destroyed || this.#waiting !== undefined) return this.#socket.flush();
    this.#socket.finish();
    this.#socket.fail();
    count(-1);
  }
  #send() {
    if (this.#waiting === undefined) return;
    const taken = this.#socket.receive(this.#waiting);
    const isAllTaken = taken < 0 || taken === this.#waiting.length;
    this.#waiting = isAllTaken ? undefined : this.#waiting.subarray(taken);
    // The client is gone.
    if (taken < 0) this.#connection.destroy();
  }
}

/** Connections with something for the host, which goes out once the program's callback has ended. */
let toFlush = [];
function changed(connection) {
  toFlush.push(connection);
  if (toFlush.length === 1) later(flushAll);
}
function flushAll() {
  const connections = toFlush;
  toFlush = [];
  for (const { outside } of connections) outside.flush();
}

function begin(server) {
  count(1);
  // What `net/outside.js` knows of it. An `End` has told the server already.
  server.outside = { isClosing: false, accept() {} };
  listenOutside(server.outside, () => new End(server));
}
function end(server) {
  count(-1);
  server.outside.isClosing = true;
}

module.exports = { begin, changed, end };
