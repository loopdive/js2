// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * An end of a connection that the program has (`LibuvStreamWrap` in `src/stream_wrap.cc`). The other end is one too:
 * what one writes the other reads, in the order of a system whose sockets hold `CAPACITY` bytes. Or it is a socket of
 * the host (`net/outside.js`). What an end calls of the other: `isClosing`, `receive`, `finish`, `flush`, `fail`.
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

  /** Makes `other` the other end of this one. */
  join(other) {
    this.#peer = other;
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
      // A later IPC recipient owns a new reader, even if the previous one saw EOF.
      this.readOutcome = outcome;
      this.readStop();
      this.#report(outcome);
      return;
    }
    const bytes = this.#take(Math.min(this.#receivedSize, this.#userBuffer?.byteLength ?? LONGEST_READ));
    this.bytesRead += bytes.length;
    this.#peer?.flush();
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
    // A write already owns a snapshot. Hand it off when the read spans the
    // whole allocation. A slice could expose other, still queued bytes.
    const first = this.#received[0];
    this.#receivedSize -= size;
    if (first.length === size && first.buffer.byteLength === size) return this.#received.shift();
    const bytes = new Uint8Array(size);
    for (let at = 0; at < size; ) {
      const [first] = this.#received;
      const part = first.subarray(0, size - at);
      bytes.set(part, at);
      at += part.length;
      if (part.length === first.length) this.#received.shift();
      else this.#received[0] = first.subarray(part.length);
    }
    return bytes;
  }

  get receiveCapacity() {
    return CAPACITY - this.#receivedSize;
  }
  /** Takes of the bytes what it has room for; answers how many, or an error. `flush` of the other end follows for the rest. */
  receive(bytes) {
    const size = Math.min(bytes.length, this.receiveCapacity);
    if (!size) return 0;
    this.#received.push(size === bytes.length ? bytes : bytes.subarray(0, size));
    this.#receivedSize += size;
    this.#pump();
    return size;
  }
  /** Nothing comes any more: the other end is done, or it is gone with an error. */
  finish(outcome) {
    this.#outcome = outcome;
    if (outcome !== uv.UV_EOF) {
      this.#received = [];
      this.#receivedSize = 0;
      this.fail(outcome);
    }
    this.#pump();
  }

  /** Hands on what waits, as far as the other end takes it. */
  flush() {
    while (this.#waiting.length > 0) {
      const [first] = this.#waiting;
      const { bytes, request, complete } = first;
      if (bytes === undefined) this.#endPeer(uv.UV_EOF);
      else {
        const taken = this.#peer.receive(bytes);
        if (taken < 0) return this.fail(taken);
        this.writeQueueSize -= taken;
        if (taken < bytes.length) {
          if (taken) first.bytes = bytes.subarray(taken);
          break;
        }
      }
      this.#waiting.shift();
      complete(() => this.#settle(request, 0));
    }
    this.update();
  }
  /** The connection is gone: what waits to be written fails. */
  fail(error) {
    for (const { request, complete } of this.#waiting.splice(0)) complete(() => this.#settle(request, error));
    this.writeQueueSize = 0;
    this.update();
  }
  #settle(request, status) {
    if (request.oncomplete === undefined) request.writeStatus = status;
    else request.oncomplete(status);
  }

  #write(chunks, supplied) {
    const size = chunks.reduce((sum, { byteLength }) => sum + byteLength, 0);
    streamBaseState[stream.kBytesWritten] = size;
    streamBaseState[stream.kLastWriteWasAsync] = 0;
    streamBaseState[stream.kLastWriteErr] = 0;
    if (this.#peer === undefined) return uv.UV_ENOTCONN;
    if (this.#isEnded) return uv.UV_EPIPE;
    if (this.#peer.isClosing) {
      // The system learns only from the first write that nobody is there.
      this.#isEnded = true;
      this.finish(uv.UV_ECONNRESET);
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
    const taken = this.#waiting.length === 0 ? this.#peer.receive(bytes) : 0;
    if (taken < 0) return taken;
    if (taken === size) return 0;
    const request = supplied ?? new stream.WriteWrap();
    this.#waiting.push({ bytes: bytes.subarray(taken), request, complete: completer("SimpleWriteWrap") });
    this.writeQueueSize += size - taken;
    streamBaseState[stream.kLastWriteWasAsync] = 1;
    this.update();
    return supplied ? 0 : request;
  }
  writeBuffer(request, buffer) {
    return this.#write([buffer], request);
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
  #writeString(text, encoding, request) {
    return this.#write([requireBuiltin("buffer").Buffer.from(text, encoding)], request);
  }
  writeUtf8String(request, text) {
    return this.#writeString(text, "utf8", request);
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
    this.#waiting.push({ request, complete: completer("SimpleShutdownWrap") });
    this.flush();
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
    this.#peer.finish(outcome);
  }
  #leave(outcome) {
    this.fail(uv.UV_ECANCELED);
    const peer = this.#peer;
    if (peer === undefined || peer.isClosing) return;
    if (outcome !== uv.UV_EOF || !this.#hasEndedPeer) this.#endPeer(outcome);
    peer.fail(uv.UV_ECONNRESET);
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
  /** Gives the program its end of a new connection. */
  accept(socket) {
    this.complete(() => (this.isClosing ? socket.reset() : this.onconnection(0, socket)));
  }
  get isListening() {
    return this.#isListening && !this.isClosing;
  }
  /** Connects to the handle that `findServer` finds; `makeOther` makes the end that this one gives its program. */
  startConnecting(request, findServer, makeOther, connectOutside) {
    this.#isConnecting = true;
    this.update();
    const complete = completer("ConnectWrap");
    const connected = (status) => {
      this.#isConnecting = false;
      if (!this.isClosing) this.update();
      // A server hears of the connection before its client does, which may have closed its end by then.
      complete(() => {
        if (this.isClosing) status = uv.UV_ECANCELED;
        request.oncomplete?.(status, this, request, status === 0, status === 0);
      });
    };
    completeForSystem(() => {
      const server = this.isClosing ? uv.UV_ECANCELED : findServer();
      if (server === uv.UV_ECONNREFUSED && connectOutside) return connectOutside(connected);
      if (typeof server === "number") return connected(server);
      const other = makeOther(server);
      this.join(other);
      other.join(this);
      server.accept(other);
      connected(0);
    });
    return 0;
  }
};
