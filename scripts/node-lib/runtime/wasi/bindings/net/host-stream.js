// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * The other end of a stream that the program has (`net/connection.js`): a descriptor of the host, which is a socket or a
 * stream of a child process.
 */
const { library } = requireBuiltin;
const { watch } = library.internalBinding("net/readiness");
const { ERROR, WORDS, BYTES, BYTES_SIZE, loadBytes, loadWord, storeBytes, storeNumber } =
  library.internalBinding("wasi");
// By name: a call of a member of an object is not one of the host's functions to js2, but one of any.
const { fd_close, fd_read, fd_write, sock_shutdown } = library.internalBinding("wasi");
const { UV_ECONNRESET, UV_EOF, UV_EPIPE } = library.internalBinding("uv");

const WRITE_END = 2;
/** Where a call leaves its answer, and the one buffer of a call. */
const [RESULT, VECTOR] = [WORDS + 8, WORDS + 16];

const [NOT_READY, FAILED] = [-1, -2];
/** The one vector of a call, for `length` bytes. */
function vector(length) {
  storeNumber(VECTOR, BYTES);
  storeNumber(VECTOR + 4, length);
  return VECTOR;
}
/** How many bytes a call moved that ended with `error`, or one of these. */
function moved(error) {
  if (error !== 0) return error === ERROR.again ? NOT_READY : FAILED;
  return loadWord(RESULT);
}

/** What goes over a connection as Node's `net` has it. A program that has it as text names its own functions. */
const OF_BYTES = { load: loadBytes, store: storeBytes };

class HostStream {
  #descriptor;
  #end;
  #watch;
  /** Whether the client sends nothing more, and whether the host takes nothing at the moment. */
  #hasReadAll = false;
  #isFull = false;
  /** Copy what comes and goes between the memory and the program (`OF_BYTES`). */
  #load;
  #store;

  constructor(descriptor, end, { load, store } = OF_BYTES) {
    this.#load = load;
    this.#store = store;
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
      this.#store(BYTES, bytes, taken, length);
      const size = moved(fd_write(this.#descriptor, vector(length), 1, RESULT));
      if (size === FAILED) return UV_EPIPE;
      if (size === NOT_READY) this.#isFull = true;
      else taken += size;
    }
    this.flush();
    return taken;
  }
  finish() {
    sock_shutdown(this.#descriptor, WRITE_END);
  }
  /** Waits for what the program's end has room for, and for the host where it is full. */
  flush() {
    this.#watch.wait(!this.#hasReadAll && this.#end.hasRoom, this.#isFull);
  }
  /** The program has closed its end. */
  fail() {
    this.isClosing = true;
    this.#watch.end();
    fd_close(this.#descriptor);
  }

  #read() {
    const size = moved(fd_read(this.#descriptor, vector(BYTES_SIZE), 1, RESULT));
    if (size > 0) this.#end.receive(this.#load(BYTES, size));
    else if (size !== NOT_READY) {
      this.#hasReadAll = true;
      this.#end.finish(size === 0 ? UV_EOF : UV_ECONNRESET);
    }
    this.flush();
  }
}

module.exports = { HostStream };
