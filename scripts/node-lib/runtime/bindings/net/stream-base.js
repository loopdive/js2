// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * What reads and writes for a stream of the program (`src/stream_base.cc`). A class below this one has `send`, which
 * takes a list of buffers and answers 0, an error, or a request that `settle` ends.
 */
const { library } = requireBuiltin;
const { HandleWrap } = library.internalBinding("handle_wrap");
const stream = library.internalBinding("stream_wrap");
const { streamBaseState } = stream;

const bufferOf = (text, encoding) => requireBuiltin("buffer").Buffer.from(text, encoding);

/** So many bytes come at once at most. */
const LONGEST_READ = 65536;
module.exports.LONGEST_READ = LONGEST_READ;

module.exports.StreamBase = class StreamBase extends HandleWrap {
  isStreamBase = true;
  bytesRead = 0;
  bytesWritten = 0;
  fd = -1;
  #reader;
  #userBuffer;

  /** Whether nothing comes and goes any more. */
  isGone() {
    return this.isClosing;
  }
  /** From now on `reader.onRead(count, bytes)` gets what comes, in the place of the program's `onread`. */
  consume(reader) {
    this.#reader = reader;
  }
  unconsume(reader) {
    if (this.#reader === reader) this.#reader = undefined;
  }
  /** The program wants what comes in `buffer`, until it names another one. */
  useUserBuffer(buffer) {
    this.#userBuffer = buffer;
  }
  /** For the classes below this one: so many bytes `giveBytes` takes at most. */
  get longestRead() {
    return this.#userBuffer?.byteLength ?? LONGEST_READ;
  }
  giveBytes(bytes) {
    this.bytesRead += bytes.length;
    if (this.#userBuffer === undefined) return void this.give(bytes.length, bytes);
    const { buffer, byteOffset } = this.#userBuffer;
    new Uint8Array(buffer, byteOffset, bytes.length).set(bytes);
    this.#userBuffer = this.give(bytes.length) ?? this.#userBuffer;
  }
  /** For the classes below this one: gives on `count` bytes, or the end or an error, which is negative. */
  give(count, bytes) {
    if (this.#reader !== undefined) this.#reader.onRead(count, bytes);
    else return this.tell(count, bytes);
  }
  /** Tells the program; what it answers is where it wants the next bytes. */
  tell(count, bytes) {
    streamBaseState[stream.kReadBytesOrError] = count;
    streamBaseState[stream.kArrayBufferOffset] = bytes?.byteOffset ?? 0;
    return this.onread(bytes?.buffer);
  }

  /** For `send`: where the program looks how its write went. */
  noteWrite(size, isAsync, error = 0) {
    streamBaseState[stream.kBytesWritten] = size;
    streamBaseState[stream.kLastWriteWasAsync] = isAsync ? 1 : 0;
    streamBaseState[stream.kLastWriteErr] = error;
  }
  settle(request, status) {
    if (request.oncomplete === undefined) request.writeStatus = status;
    else request.oncomplete(status);
  }

  writeBuffer(request, buffer) {
    return this.send([buffer]);
  }
  writev(request, chunks, areBuffers) {
    if (areBuffers) return this.send(chunks);
    const buffers = [];
    for (let index = 0; index < chunks.length; index += 2) {
      const chunk = chunks[index];
      buffers.push(typeof chunk === "string" ? bufferOf(chunk, chunks[index + 1]) : chunk);
    }
    return this.send(buffers);
  }
  writeUtf8String(request, text) {
    return this.send([bufferOf(text, "utf8")]);
  }
  writeAsciiString(request, text) {
    return this.send([bufferOf(text, "latin1")]);
  }
  writeLatin1String(request, text) {
    return this.send([bufferOf(text, "latin1")]);
  }
  writeUcs2String(request, text) {
    return this.send([bufferOf(text, "utf16le")]);
  }
};
