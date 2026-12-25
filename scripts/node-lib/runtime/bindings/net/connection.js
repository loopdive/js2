// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * The two ends of a connection within the program (`LibuvStreamWrap` in `src/stream_wrap.cc`): what one writes the
 * other reads, in the order of a system whose sockets hold `CAPACITY` bytes.
 */
const { library } = requireBuiltin;
const { HandleWrap } = library.internalBinding("handle_wrap");
const { completeForSystem, completer } = library.internalBinding("timers");
const uv = library.internalBinding("uv");
const stream = library.internalBinding("stream_wrap");
const { streamBaseState } = stream;
const CAPACITY = 1024 * 1024;
const LONGEST_READ = 65536;

module.exports.StreamHandle = class StreamHandle extends HandleWrap {
  // Node would let its HTTP parser read the connection itself, past the socket.
  isStreamBase = false;
  bytesRead = 0;
  bytesWritten = 0;
  writeQueueSize = 0;
  fd = -1;
  /** The other end, once there is a connection. */
  #peer;
  #isReading = false;
  #isPumping = false;
  /** What has come and the program has not read. */
  #received = [];
  #receivedSize = 0;
  /** What comes after that: nothing yet, the end, or an error. */
  #outcome;
  /** Whether the program writes no more, and whether the other end knows. */
  #isEnded = false;
  #hasEndedPeer = false;
  #userBuffer;
  /** Writes that wait until the other end has room, and the request to end after them; each with its `complete`. */
  #waiting = [];

  /** Connects this handle and `other`. */
  join(other) {
    this.#peer = other;
    other.#peer = this;
  }
  /** For the classes below this one: what else keeps it active. */
  isBusy() {
    return false;
  }
  update() {
    this.setActive(this.isBusy() || this.#isReading || this.#waiting.length > 0);
  }

  readStart() {
    if (this.isClosing) return uv.UV_EBADF;
    this.#isReading = true;
    this.update();
    this.#pump();
    return 0;
  }
  readStop() {
    this.#isReading = false;
    this.update();
    return 0;
  }
  useUserBuffer(buffer) {
    this.#userBuffer = buffer;
  }

  hasPendingRead() {
    return this.#receivedSize > 0 || this.#outcome !== undefined;
  }
  #pump() {
    if (this.#isPumping || !this.#isReading || !this.hasPendingRead()) return;
    this.#isPumping = true;
    this.complete(() => {
      this.#isPumping = false;
      if (this.#isReading && !this.isClosing) this.#read();
    });
  }
  #read() {
    if (this.#receivedSize === 0) {
      const outcome = this.#outcome;
      this.#outcome = undefined;
      this.readStop();
      this.#report(outcome);
      return;
    }
    const bytes = this.#take(Math.min(this.#receivedSize, this.#userBuffer?.byteLength ?? LONGEST_READ));
    this.bytesRead += bytes.length;
    this.#peer?.#flush();
    // The program can stop reading while it looks at these.
    this.#pump();
    if (this.#userBuffer === undefined) this.#report(bytes.length, bytes.buffer);
    else {
      const { buffer, byteOffset } = this.#userBuffer;
      new Uint8Array(buffer, byteOffset, bytes.length).set(bytes);
      this.#userBuffer = this.#report(bytes.length) ?? this.#userBuffer;
    }
  }
  #report(count, buffer) {
    streamBaseState[stream.kReadBytesOrError] = count;
    streamBaseState[stream.kArrayBufferOffset] = 0;
    return this.onread(buffer);
  }
  #take(size) {
    const bytes = new Uint8Array(size);
    for (let at = 0; at < size; ) {
      const [first] = this.#received;
      const part = first.subarray(0, size - at);
      bytes.set(part, at);
      at += part.length;
      if (part.length === first.length) this.#received.shift();
      else this.#received[0] = first.subarray(part.length);
    }
    this.#receivedSize -= size;
    return bytes;
  }

  #receive(bytes) {
    this.#received.push(bytes);
    this.#receivedSize += bytes.length;
    this.#pump();
  }
  /** Nothing comes any more: the other end is done, or it is gone with an error. */
  #finish(outcome) {
    this.#outcome = outcome;
    if (outcome !== uv.UV_EOF) {
      this.#received = [];
      this.#receivedSize = 0;
      this.#fail(outcome);
    }
    this.#pump();
  }

  /** Hands on what waits, as far as the other end has room. */
  #flush() {
    while (this.#waiting.length > 0 && this.#peer.#receivedSize < CAPACITY) {
      const { bytes, request, complete } = this.#waiting.shift();
      if (bytes === undefined) this.#endPeer(uv.UV_EOF);
      else {
        this.writeQueueSize -= bytes.length;
        this.#peer.#receive(bytes);
      }
      complete(() => this.#settle(request, 0));
    }
    this.update();
  }
  #fail(error) {
    for (const { request, complete } of this.#waiting.splice(0)) complete(() => this.#settle(request, error));
    this.writeQueueSize = 0;
    this.update();
  }
  #settle(request, status) {
    if (request.oncomplete === undefined) request.writeStatus = status;
    else request.oncomplete(status);
  }

  #write(chunks) {
    const size = chunks.reduce((sum, { byteLength }) => sum + byteLength, 0);
    streamBaseState[stream.kBytesWritten] = size;
    streamBaseState[stream.kLastWriteWasAsync] = 0;
    streamBaseState[stream.kLastWriteErr] = 0;
    if (this.#peer === undefined) return uv.UV_ENOTCONN;
    if (this.#isEnded) return uv.UV_EPIPE;
    if (this.#peer.isClosing) {
      // The system learns only from the first write that nobody is there.
      this.#isEnded = true;
      this.#finish(uv.UV_ECONNRESET);
      return 0;
    }
    this.bytesWritten += size;
    // The program may write to its buffer again.
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const { buffer, byteOffset, byteLength } of chunks) {
      bytes.set(new Uint8Array(buffer, byteOffset, byteLength), at);
      at += byteLength;
    }
    if (this.#waiting.length === 0 && this.#peer.#receivedSize < CAPACITY) {
      if (size > 0) this.#peer.#receive(bytes);
      return 0;
    }
    const request = new stream.WriteWrap();
    this.#waiting.push({ bytes, request, complete: completer() });
    this.writeQueueSize += size;
    streamBaseState[stream.kLastWriteWasAsync] = 1;
    this.update();
    return request;
  }
  writeBuffer(request, buffer) {
    return this.#write([buffer]);
  }
  writev(request, chunks, areBuffers) {
    if (areBuffers) return this.#write(chunks);
    const { Buffer } = requireBuiltin("buffer");
    const buffers = [];
    for (let index = 0; index < chunks.length; index += 2) {
      const chunk = chunks[index];
      buffers.push(typeof chunk === "string" ? Buffer.from(chunk, chunks[index + 1]) : chunk);
    }
    return this.#write(buffers);
  }
  #writeString(text, encoding) {
    return this.#write([requireBuiltin("buffer").Buffer.from(text, encoding)]);
  }
  writeUtf8String(request, text) {
    return this.#writeString(text, "utf8");
  }
  writeAsciiString(request, text) {
    return this.#writeString(text, "latin1");
  }
  writeLatin1String(request, text) {
    return this.#writeString(text, "latin1");
  }
  writeUcs2String(request, text) {
    return this.#writeString(text, "utf16le");
  }

  shutdown(request) {
    if (this.#peer === undefined || this.#isEnded) return uv.UV_ENOTCONN;
    this.#isEnded = true;
    this.#waiting.push({ request, complete: completer() });
    this.#flush();
    return 0;
  }
  setBlocking() {
    return 0;
  }
  /** Ends the connection for the other end with an error. */
  reset(callback) {
    if (this.isClosing) return 0;
    this.#leave(uv.UV_ECONNRESET);
    super.close(callback);
    return 0;
  }
  close(callback) {
    // The system says that what came was not read.
    if (!this.isClosing) this.#leave(this.#receivedSize > 0 ? uv.UV_ECONNRESET : uv.UV_EOF);
    super.close(callback);
  }
  #endPeer(outcome) {
    this.#hasEndedPeer = true;
    this.#peer.#finish(outcome);
  }
  #leave(outcome) {
    this.#fail(uv.UV_ECANCELED);
    const peer = this.#peer;
    if (peer === undefined || peer.isClosing) return;
    if (outcome !== uv.UV_EOF || !this.#hasEndedPeer) this.#endPeer(outcome);
    peer.#fail(uv.UV_ECONNRESET);
    peer.onleft?.();
  }
};

/** Waits for a connection to `path` or a port, and gives each to the program (`ConnectionWrap::OnConnection`). */
module.exports.ListeningHandle = class ListeningHandle extends module.exports.StreamHandle {
  #isListening = false;
  #isConnecting = false;

  isBusy() {
    return this.#isListening || this.#isConnecting;
  }
  startListening() {
    this.#isListening = true;
    this.update();
    return 0;
  }
  get isListening() {
    return this.#isListening && !this.isClosing;
  }
  /** Connects to the handle that `findServer` finds; `makeOther` makes the end that this one gives its program. */
  startConnecting(request, findServer, makeOther) {
    this.#isConnecting = true;
    this.update();
    const complete = completer();
    completeForSystem(() => {
      this.#isConnecting = false;
      const server = this.isClosing ? uv.UV_ECANCELED : findServer();
      let status = server;
      if (typeof server !== "number") {
        status = 0;
        const other = makeOther(server);
        this.join(other);
        server.complete(() => (server.isClosing ? other.reset() : server.onconnection(0, other)));
      }
      if (!this.isClosing) this.update();
      // A server hears of the connection before its client does, which may have closed its end by then.
      complete(() => {
        if (this.isClosing) status = uv.UV_ECANCELED;
        request.oncomplete?.(status, this, request, status === 0, status === 0);
      });
    });
    return 0;
  }
};
