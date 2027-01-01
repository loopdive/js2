// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * Connections from outside a WASI command. A command cannot open a port: its host does so and hands it the listening
 * sockets, which go to the servers of the program in the order in which they listen.
 */
const { library } = requireBuiltin;
const { watch } = library.internalBinding("net/readiness");
const { ERROR, WORDS, load, loadWord } = library.internalBinding("wasi");
// By name: a call of a member of an object is not one of the host's functions to js2, but one of any.
const { fd_fdstat_get, sock_accept } = library.internalBinding("wasi");
const { HostStream } = library.internalBinding("net/host-stream");
const { setTimeout } = library.internalBinding("timers");

const FIRST_DESCRIPTOR = 3;
const SOCKET_STREAM = 6;
const NONBLOCKING = 4;
/** Milliseconds until the next try to accept a connection. */
const RETRY = 100;
/** Where a call leaves its answer. */
const RESULT = WORDS + 8;

function* givenSockets() {
  for (let descriptor = FIRST_DESCRIPTOR; fd_fdstat_get(descriptor, WORDS + 24) === 0; descriptor++)
    if (load(WORDS + 24) === SOCKET_STREAM) yield descriptor;
}

/** A listening socket of the host, for one server after the other. */
class GivenSocket {
  #descriptor;
  #server;
  #makeSocket;
  #copies;
  #watch;

  constructor(descriptor) {
    this.#descriptor = descriptor;
  }
  get isFree() {
    return this.#server === undefined || this.#server.isClosing;
  }
  serve(server, makeSocket, copies) {
    this.#server = server;
    this.#makeSocket = makeSocket;
    this.#copies = copies;
    this.#watch ??= watch(this.#descriptor, () => this.#accept());
    this.#watch.wait(true, false);
  }
  #accept() {
    if (this.isFree) return this.#watch.wait(false, false);
    const error = sock_accept(this.#descriptor, NONBLOCKING, RESULT);
    if (error === 0) {
      const descriptor = loadWord(RESULT);
      const socket = this.#makeSocket();
      new HostStream(descriptor, socket, this.#copies);
      this.#server.accept(socket);
    } else if (error !== ERROR.again) {
      // Too many open files, for one: the client waits until a descriptor may be free again.
      this.#watch.wait(false, false);
      setTimeout(() => this.#watch.wait(true, false), RETRY).unref();
    }
  }
}

let sockets;
function listenOutside(server, makeSocket, copies) {
  sockets ??= [...givenSockets()].map((descriptor) => new GivenSocket(descriptor));
  sockets.find(({ isFree }) => isFree)?.serve(server, makeSocket, copies);
}

// The descriptor is installed when the command reads its environment, after some modules have loaded.
function family() {
  if (library.familyDescriptor !== undefined) return library.internalBinding("net/family");
}
module.exports = {
  listenOutside,
  family,
  /** Makes the stream that the host has under `descriptor` the other end of `end`. */
  openOutside(descriptor, end) {
    new HostStream(descriptor, end);
    return 0;
  },
};
