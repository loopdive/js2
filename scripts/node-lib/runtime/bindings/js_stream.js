// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** The other way round: a stream of the program as a connection of the system (`src/js_stream.cc`). */
const { library } = requireBuiltin;
const { StreamBase } = library.internalBinding("net/stream-base");
const { inProgram } = library.internalBinding("callback_scope");
const { WriteWrap } = library.internalBinding("stream_wrap");
const { UV_EOF } = library.internalBinding("uv");

module.exports.JSStream = class JSStream extends StreamBase {
  constructor() {
    super();
    // The program puts a function of its own here.
    Object.defineProperty(this, "isClosing", { value: undefined, writable: true });
  }
  isGone() {
    return this.isClosing();
  }
  readStart() {
    return this.onreadstart();
  }
  readStop() {
    return this.onreadstop();
  }
  shutdown(request) {
    return this.onshutdown(request);
  }
  send(chunks) {
    const { Buffer } = requireBuiltin("buffer");
    const buffers = chunks.map((chunk) => Buffer.from(chunk));
    const size = buffers.reduce((sum, { length }) => sum + length, 0);
    this.bytesWritten += size;
    const request = new WriteWrap();
    const error = this.onwrite(request, buffers);
    this.noteWrite(size, error === 0, error);
    return error || request;
  }
  finishWrite(request, status) {
    inProgram(() => this.settle(request, status));
  }
  finishShutdown(request, status) {
    this.finishWrite(request, status);
  }
  readBuffer(buffer) {
    // The reader may keep the bytes; they are the program's.
    const bytes = new Uint8Array(buffer);
    this.bytesRead += bytes.length;
    if (bytes.length > 0) inProgram(() => this.give(bytes.length, bytes));
  }
  emitEOF() {
    inProgram(() => this.give(UV_EOF));
  }
};
