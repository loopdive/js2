// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * Connections from outside a WASI command. A command cannot open a port: its host does so and hands it the listening
 * sockets, which go to the servers of the program in the order in which they listen.
 */
const { library } = requireBuiltin;
const { StreamHandle } = library.internalBinding("net/connection");
const { watch } = library.internalBinding("net/readiness");
const { calls, ERROR, check, WORDS, BYTES, BYTES_SIZE, load, loadBytes, loadWord, storeBytes, storeNumber } =
  library.internalBinding("wasi");
const uv = library.internalBinding("uv");
const { streamBaseState, kReadBytesOrError } = library.internalBinding("stream_wrap");

const FIRST_DESCRIPTOR = 3;
const SOCKET_STREAM = 6;
const NONBLOCKING = 4;
const WRITE_END = 2;
/** Where a call leaves its answer, and the one buffer of a call. */
const [RESULT, VECTOR] = [WORDS + 8, WORDS + 16];

function* givenSockets() {
  for (let descriptor = FIRST_DESCRIPTOR; calls.fd_fdstat_get(descriptor, WORDS + 24) === 0; descriptor++)
    if (load(WORDS + 24) === SOCKET_STREAM) yield descriptor;
}

/** `call` with a vector of `length` bytes: how many it moved, or undefined where the socket is not ready. */
function move(name, descriptor, length) {
  storeNumber(VECTOR, BYTES);
  storeNumber(VECTOR + 4, length);
  const error = calls[name](descriptor, VECTOR, 1, RESULT);
  if (error === ERROR.again) return undefined;
  check(error, name);
  return loadWord(RESULT);
}

/** The outer end of a connection: what the program writes goes to the socket `descriptor`, what comes there to it. */
class Relay {
  #descriptor;
  #end = new StreamHandle();
  #watch;
  /** What the socket has not taken yet. */
  #output = [];
  #hasReadAll = false;
  #isWrittenOut = false;
  /** Whether the program has closed its end. */
  #isLeft = false;

  constructor(descriptor, socket) {
    this.#descriptor = descriptor;
    this.#end.onread = (buffer) => this.#take(streamBaseState[kReadBytesOrError], buffer);
    this.#end.onleft = () => {
      this.#isLeft = true;
      if (this.#isWrittenOut) this.#close();
    };
    this.#end.join(socket);
    // The program goes on for its own end of the connection, not for this one.
    this.#end.unref();
    this.#end.readStart();
    this.#watch = watch(
      descriptor,
      () => this.#read(),
      () => this.#write(),
    );
    this.#update();
  }

  #update() {
    if (this.#isWrittenOut && (this.#hasReadAll || this.#isLeft)) this.#close();
    else this.#watch.wait(!this.#hasReadAll && this.#end.writeQueueSize === 0, this.#output.length > 0);
  }
  #close() {
    // Once: the host gives the number to the next connection.
    if (!this.#watch.end()) return;
    this.#end.close();
    calls.fd_close(this.#descriptor);
  }
  /** Runs `part`; an error of the system ends the connection for both sides. */
  #attempt(part) {
    try {
      part();
      this.#update();
    } catch (error) {
      if (error.syscall === undefined) throw error;
      this.#end.reset();
      this.#close();
    }
  }

  #read() {
    this.#attempt(() => {
      const size = move("fd_read", this.#descriptor, BYTES_SIZE);
      if (size === undefined) return;
      if (size > 0) {
        // Where the program reads slowly, the rest waits in the socket until this is written.
        const request = this.#end.writeBuffer(undefined, loadBytes(BYTES, size));
        if (typeof request === "object") request.oncomplete = () => this.#update();
        return;
      }
      this.#hasReadAll = true;
      this.#end.shutdown({});
    });
  }

  /** What the program wrote, or a negative `count` when it writes no more. */
  #take(count, buffer) {
    if (count === uv.UV_EOF) this.#output.push(undefined);
    else if (count < 0) {
      this.#close();
      return;
    } else this.#output.push(new Uint8Array(buffer, 0, count));
    this.#end.readStop();
    this.#write();
  }
  #write() {
    this.#attempt(() => {
      while (this.#output.length > 0) {
        const [bytes] = this.#output;
        if (bytes === undefined) {
          calls.sock_shutdown(this.#descriptor, WRITE_END);
          this.#isWrittenOut = true;
        } else {
          const length = Math.min(bytes.length, BYTES_SIZE);
          storeBytes(BYTES, bytes, 0, length);
          const size = move("fd_write", this.#descriptor, length);
          if (size === undefined) return;
          if (size < bytes.length) {
            this.#output[0] = bytes.subarray(size);
            continue;
          }
        }
        this.#output.shift();
      }
      if (!this.#isWrittenOut) this.#end.readStart();
    });
  }
}

/** The listening sockets of the host, each with the server that has it. */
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
    if (this.isFree) this.#watch.wait(false, false);
    else if (calls.sock_accept(this.#descriptor, NONBLOCKING, RESULT) === 0) {
      const socket = this.#makeSocket();
      new Relay(loadWord(RESULT), socket);
      this.#server.report("onconnection", 0, socket);
    }
  }
}

let sockets;
module.exports.listenOutside = (server, makeSocket) => {
  sockets ??= [...givenSockets()].map((descriptor) => new GivenSocket(descriptor));
  sockets.find(({ isFree }) => isFree)?.serve(server, makeSocket);
};
