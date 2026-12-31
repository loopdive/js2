// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Gives what a file has to a stream of HTTP/2, as fast as that takes it (`src/stream_pipe.cc`). */
const { library } = requireBuiltin;
const { completeForSystem } = library.internalBinding("timers");

module.exports.StreamPipe = class StreamPipe {
  #isClosed = true;
  #isReading = false;
  #isAtEnd = false;
  #pendingWrites = 0;

  constructor(source, sink) {
    this.source = source;
    this.sink = sink;
    source.consume(this);
    sink.onWantsWrite = (size) => this.#read(size);
  }
  start() {
    this.#isClosed = false;
    this.#read();
  }
  #read(size) {
    if (this.#isReading || this.#isClosed) return;
    this.#isReading = true;
    this.source.readStart(size);
  }
  onRead(count, bytes) {
    const { source, sink } = this;
    if (count >= 0) {
      this.#pendingWrites++;
      const request = sink.send([bytes]);
      if (typeof request !== "object") return this.#afterWrite(request);
      this.#isReading = false;
      source.readStop();
      request.oncomplete = (status) => this.#afterWrite(status);
      return;
    }
    this.#isAtEnd = true;
    source.readStop();
    source.tell(count);
    if (this.#pendingWrites === 0) this.#end();
  }
  #afterWrite(status) {
    this.#pendingWrites--;
    if (this.#isClosed) return;
    if (this.#isAtEnd) this.#end();
    else if (status !== 0) this.unpipe();
  }
  #end() {
    this.sink.shutdown();
    this.unpipe();
  }
  unpipe() {
    if (this.#isClosed) return;
    this.#isClosed = true;
    this.source.readStop();
    this.source.unconsume(this);
    this.sink.onWantsWrite = undefined;
    completeForSystem(() => this.onunpipe?.());
  }
  isClosed() {
    return this.#isClosed;
  }
  pendingWrites() {
    return this.#pendingWrites;
  }
};
