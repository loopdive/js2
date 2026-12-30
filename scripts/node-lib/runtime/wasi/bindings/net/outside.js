// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * Connections from outside a WASI command. A command cannot open a port: its host does so and hands it the listening
 * sockets, which go to the servers of the program in the order in which they listen.
 */
const { library } = requireBuiltin;
const { watch } = library.internalBinding("net/readiness");
const { calls, ERROR, WORDS, BYTES, BYTES_SIZE, load, loadBytes, loadWord, storeBytes, storeNumber } =
  library.internalBinding("wasi");
const { UV_ECONNRESET, UV_EOF, UV_EPIPE } = library.internalBinding("uv");
const { setTimeout } = library.internalBinding("timers");

const FIRST_DESCRIPTOR = 3;
const SOCKET_STREAM = 6;
const NONBLOCKING = 4;
const WRITE_END = 2;
/** Milliseconds until the next try to accept a connection. */
const RETRY = 100;
/** Where a call leaves its answer, and the one buffer of a call. */
const [RESULT, VECTOR] = [WORDS + 8, WORDS + 16];

function* givenSockets() {
  for (let descriptor = FIRST_DESCRIPTOR; calls.fd_fdstat_get(descriptor, WORDS + 24) === 0; descriptor++)
    if (load(WORDS + 24) === SOCKET_STREAM) yield descriptor;
}

const [NOT_READY, FAILED] = [-1, -2];
/** The call `name` with a vector of `length` bytes: how many it moved, or one of these. */
function move(name, descriptor, length) {
  storeNumber(VECTOR, BYTES);
  storeNumber(VECTOR + 4, length);
  const error = calls[name](descriptor, VECTOR, 1, RESULT);
  if (error !== 0) return error === ERROR.again ? NOT_READY : FAILED;
  return loadWord(RESULT);
}

/** The other end of a connection from outside: the socket `descriptor`, for `end`, which the program has. */
class HostSocket {
  #descriptor;
  #end;
  #watch;
  /** Whether the client sends nothing more, and whether the host takes nothing at the moment. */
  #hasReadAll = false;
  #isFull = false;

  constructor(descriptor, end) {
    this.#descriptor = descriptor;
    this.#end = end;
    this.#watch = watch(
      descriptor,
      () => this.#read(),
      () => {
        this.#isFull = false;
        end.flush();
        this.flush();
      },
    );
    end.join(this);
    this.flush();
  }

  // What the program's end calls (`net/connection.js`).
  isClosing = false;
  /** Hands on at once what the host takes, as Node does: the program may end right after it. */
  receive(bytes) {
    let taken = 0;
    while (taken < bytes.length && !this.#isFull) {
      const length = Math.min(bytes.length - taken, BYTES_SIZE);
      storeBytes(BYTES, bytes, taken, length);
      const size = move("fd_write", this.#descriptor, length);
      if (size === FAILED) return UV_EPIPE;
      if (size === NOT_READY || size === 0) this.#isFull = true;
      else taken += size;
    }
    this.flush();
    return taken;
  }
  finish() {
    calls.sock_shutdown(this.#descriptor, WRITE_END);
  }
  /** Waits for what the program's end has room for, and for the host where it is full. */
  flush() {
    this.#watch.wait(!this.#hasReadAll && this.#end.receiveCapacity > 0, this.#isFull);
  }
  /** The program has closed its end. */
  fail() {
    this.isClosing = true;
    this.#watch.end();
    calls.fd_close(this.#descriptor);
  }

  #read() {
    // Unlike a local sender, the host cannot replay a suffix after fd_read.
    const room = Math.min(BYTES_SIZE, this.#end.receiveCapacity);
    if (!room) return this.flush();
    const size = move("fd_read", this.#descriptor, room);
    if (size > 0) this.#end.receive(loadBytes(BYTES, size));
    else if (size !== NOT_READY) {
      this.#hasReadAll = true;
      this.#end.finish(size === 0 ? UV_EOF : UV_ECONNRESET);
    }
    this.flush();
  }
}

/** A listening socket of the host, for one server after the other. */
class GivenSocket {
  #descriptor;
  #server;
  #makeSocket;
  #watch;

  constructor(descriptor) {
    this.#descriptor = descriptor;
  }
  get isFree() {
    return this.#server === undefined || this.#server.isClosing;
  }
  serve(server, makeSocket) {
    this.#server = server;
    this.#makeSocket = makeSocket;
    this.#watch ??= watch(this.#descriptor, () => this.#accept());
    this.#watch.wait(true, false);
  }
  #accept() {
    if (this.isFree) return this.#watch.wait(false, false);
    const error = calls.sock_accept(this.#descriptor, NONBLOCKING, RESULT);
    if (error === 0) {
      const descriptor = loadWord(RESULT);
      const socket = this.#makeSocket();
      new HostSocket(descriptor, socket);
      this.#server.accept(socket);
    } else if (error !== ERROR.again) {
      // Too many open files, for one: the client waits until a descriptor may be free again.
      this.#watch.wait(false, false);
      setTimeout(() => this.#watch.wait(true, false), RETRY).unref();
    }
  }
}

let sockets;
function listenOutside(server, makeSocket) {
  sockets ??= [...givenSockets()].map((descriptor) => new GivenSocket(descriptor));
  sockets.find(({ isFree }) => isFree)?.serve(server, makeSocket);
}

// The descriptor is installed when the command reads its environment, after some modules have loaded.
function family() {
  if (library.familyDescriptor !== undefined) return library.internalBinding("net/family");
}
module.exports = { listenOutside, family };
