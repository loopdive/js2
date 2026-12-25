// Runs the server and hands the host's connections to it, the way Node documents for streams of one's own:
// `server.emit("connection", stream)`. Bytes cross the boundary as the characters of a string.
"use strict";
const { Duplex } = require("node:stream");
const server = require("./server.cjs");

/** The program's end of a connection of the host. */
class HostConnection extends Duplex {
  /** What the server has written and the host has not read. */
  written = [];

  // What the client sends comes when the host says so, however much the server has read.
  _read() {}
  _write(bytes, encoding, done) {
    this.written.push(bytes);
    done();
  }
  /** The server calls this, as a method of Node's sockets, when it wants no further request. */
  destroySoon() {
    this.end(() => this.destroy());
  }
}

/** By the host's number for a connection. */
const connections = new Map();

function open(id) {
  const connection = new HostConnection();
  connections.set(id, connection);
  server.emit("connection", connection);
}

// What a host asks for happens in the next `advance`, as a callback of the program.
globalThis.httpGateway = {
  open: (id) => setImmediate(open, id),
  write: (id, bytes) => setImmediate(() => connections.get(id).push(bytes, "latin1")),
  end: (id) => setImmediate(() => connections.get(id).push(null)),
  read: (id) => Buffer.concat(connections.get(id).written.splice(0)).toString("latin1"),
  isClosed: (id) => connections.get(id).closed,
  forget: (id) => connections.delete(id),
};
