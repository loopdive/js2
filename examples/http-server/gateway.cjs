// Runs the server and passes the host's connections on to it: each is a connection of the program to itself, so that
// the server sees one of Node's sockets. Bytes cross the boundary as the characters of a string.
"use strict";
require("./server.cjs");
const net = require("node:net");
const PORT = Number(process.env.PORT) || 8080;

/** By the host's number for a connection: the socket, what it has received and the host has not read, whether it ended. */
const connections = new Map();

function open(id) {
  const connection = { socket: net.connect(PORT, "127.0.0.1"), received: [], isClosed: false };
  connection.socket.on("data", (chunk) => connection.received.push(chunk));
  connection.socket.on("error", () => {});
  connection.socket.on("close", () => (connection.isClosed = true));
  connections.set(id, connection);
}

// What a host asks for happens in the next `advance`, as a callback of the program.
globalThis.httpGateway = {
  open: (id) => setImmediate(open, id),
  write: (id, bytes) => setImmediate(() => connections.get(id).socket.write(Buffer.from(bytes, "latin1"))),
  end: (id) => setImmediate(() => connections.get(id).socket.end()),
  read: (id) => Buffer.concat(connections.get(id).received.splice(0)).toString("latin1"),
  isClosed: (id) => connections.get(id).isClosed,
  forget: (id) => connections.delete(id),
};
