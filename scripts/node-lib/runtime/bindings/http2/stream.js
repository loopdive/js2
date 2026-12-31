// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** One request and its answer (`Http2Stream` of `src/node_http2.cc`); the session makes it and gives it what comes. */
const { library } = requireBuiltin;
const { currentFrame, call } = library.internalBinding("callback_scope");
const { constants } = library.internalBinding("http2/constants");
const { callbacks } = library.internalBinding("http2/callbacks");
const { StreamBase } = library.internalBinding("net/stream-base");
const { WriteWrap } = library.internalBinding("stream_wrap");
const { completeForSystem } = library.internalBinding("timers");
const { UV_EOF, UV_EPIPE, UV_ECANCELED } = library.internalBinding("uv");
const { NGHTTP2_CANCEL, NGHTTP2_ENHANCE_YOUR_CALM, NGHTTP2_REFUSED_STREAM } = constants;
const { STREAM_OPTION_EMPTY_PAYLOAD, STREAM_OPTION_GET_TRAILERS, NGHTTP2_NV_FLAG_NO_INDEX } = constants;

/** What Node counts against `maxSessionMemory`: for a stream, a header, and each part of a body, beside their bytes. */
const STREAM_SIZE = 600;
const HEADER_SIZE = 32;
const CHUNK_SIZE = 128;

const streamState = new Float64Array(6);

/** The headers in Node's form, `name\0value\0flags` one after the other and how many they are. */
function headersOf([text, count]) {
  const headers = [];
  for (let at = 0; headers.length < count; ) {
    const nameEnd = text.indexOf("\0", at);
    const valueEnd = text.indexOf("\0", nameEnd + 1);
    const isSensitive = (text.charCodeAt(valueEnd + 1) & NGHTTP2_NV_FLAG_NO_INDEX) !== 0;
    headers.push({ name: text.slice(at, nameEnd), value: text.slice(nameEnd + 1, valueEnd), isSensitive });
    at = valueEnd + 2;
  }
  return headers;
}

class Http2Stream extends StreamBase {
  #session;
  #id;
  #frame = currentFrame();
  #code = 0;
  isDestroyed = false;
  isClosed = false;
  /** Whether the other end has ended it with an error. */
  isReset = false;
  isReading = false;
  #isWritable = true;
  #hasTrailers = false;

  /** What the program writes, until it is on its way; the last buffer of a write has its request. */
  #queue = [];
  #queueSize = 0;

  /** The headers that come now, their kind, and how much they and those before them count. */
  #headers = [];
  headersKind;
  #headersSize = 0;
  /** What later settings say holds for later streams. */
  #mostHeaders;
  #mostHeaderBytes;
  #keptHeadersSize = 0;

  /** The parts of the body that the program has and may not have read yet. */
  #unread = [];
  #unreadSize = 0;
  #unreadMemory = 0;
  /** What came while it did not want any; the other end hears of it only after that. */
  #pausedSize = 0;

  constructor(session, id, kind, options = 0) {
    super();
    this.#session = session;
    this.#id = id;
    this.headersKind = kind;
    this.#mostHeaders = session.mostHeaders;
    this.#mostHeaderBytes = session.mostHeaderBytes();
    if (options & STREAM_OPTION_GET_TRAILERS) this.#hasTrailers = true;
    if (options & STREAM_OPTION_EMPTY_PAYLOAD) this.shutdown();
    session.addStream(this);
  }
  id() {
    return this.#id;
  }
  call(callback, ...args) {
    return call(this.#frame, callback, this, ...args);
  }

  // What comes.

  startHeaders(kind) {
    this.#session.memory -= this.#headersSize;
    this.#headersSize = 0;
    this.#headers = [];
    this.headersKind = kind;
  }
  /** False where there are too many. */
  addHeader(name, value, isSensitive) {
    if (name === "") return true;
    const size = name.length + value.length + HEADER_SIZE;
    const isTooMuch = this.#headers.length === this.#mostHeaders || this.#headersSize + size > this.#mostHeaderBytes;
    if (isTooMuch || !this.#session.hasMemory(size)) return false;
    this.#headers.push({ name, value, isSensitive });
    this.#headersSize += size;
    this.#session.memory += size;
    return true;
  }
  takeHeaders() {
    // They count as long as the stream is there, as the program can have them.
    this.#keptHeadersSize += this.#headersSize;
    this.#headersSize = 0;
    return this.#headers.splice(0);
  }
  /** Headers that cannot be sent leave no room for those that came. */
  dropHeaders() {
    this.#headers = [];
    this.#session.memory -= this.#headersSize;
    this.#headersSize = 0;
  }

  receive(bytes) {
    const session = this.#session;
    const { length } = bytes;
    this.bytesRead += length;
    this.#unread.push(length);
    this.#unreadSize += length;
    this.#unreadMemory += length + CHUNK_SIZE;
    session.holdUnread(length + CHUNK_SIZE);
    this.call(this.tell, length, bytes);
    if (this.isDestroyed) return;
    if (this.isReading) session.protocol.consumeOf(this.#id, length);
    else this.#pausedSize += length;
  }
  receiveEnd() {
    this.call(this.tell, UV_EOF);
  }
  /** The program has `left` bytes that it has not read. */
  consumeInbound(left) {
    if (this.isDestroyed || !Number.isSafeInteger(left) || left < 0 || left >= this.#unreadSize) return;
    let read = this.#unreadSize - left;
    let memory = read;
    while (read > 0) {
      const [first] = this.#unread;
      if (read < first) {
        this.#unread[0] = first - read;
        break;
      }
      read -= first;
      this.#unread.shift();
      memory += CHUNK_SIZE;
    }
    this.#unreadSize = left;
    this.#unreadMemory -= memory;
    this.#session.releaseUnread(memory);
  }
  readStart() {
    this.#session.outgoing.inScope(() => {
      this.isReading = true;
      this.#session.protocol.consumeOf(this.#id, this.#pausedSize);
      this.#pausedSize = 0;
      this.#session.startReading();
    });
    return 0;
  }
  readStop() {
    this.isReading = false;
    return 0;
  }

  // What the program sends.

  respond(headers, options) {
    if (options & STREAM_OPTION_GET_TRAILERS) this.#hasTrailers = true;
    const hasBody = this.#isWritable && !(options & STREAM_OPTION_EMPTY_PAYLOAD);
    return this.#submit(headers, !hasBody, hasBody);
  }
  info(headers) {
    return this.#submit(headers, false, false);
  }
  trailers(headers) {
    // Some browsers stumble over headers without any; an empty part of the body says the same.
    if (headers[1] === 0) return this.#session.outgoing.inScope(() => this.#session.protocol.startBody(this.#id));
    return this.#submit(headers, true, false);
  }
  #submit(headers, endsStream, hasBody) {
    return this.#session.outgoing.inScope(() =>
      this.#session.protocol.headers(this.#id, headersOf(headers), endsStream, hasBody),
    );
  }
  /** The new stream, or an error. */
  pushPromise(headers, options) {
    return this.#session.outgoing.inScope(() => {
      const id = this.#session.protocol.promise(this.#id, headersOf(headers));
      return id > 0 ? new Http2Stream(this.#session, id, constants.NGHTTP2_HCAT_HEADERS, options) : id;
    });
  }
  /** Nobody heeds the order of streams (RFC 9113, 5.3.2). */
  priority() {}

  send(buffers) {
    const size = buffers.reduce((sum, { byteLength }) => sum + byteLength, 0);
    this.bytesWritten += size;
    const isTaken = this.#isWritable && !this.isDestroyed;
    this.noteWrite(size, isTaken, isTaken ? 0 : UV_EOF);
    if (!isTaken) return UV_EOF;
    const request = new WriteWrap();
    this.#session.outgoing.inScope(() => {
      buffers.forEach(({ buffer, byteOffset, byteLength }, index) => {
        const bytes = new Uint8Array(buffer, byteOffset, byteLength);
        this.#queue.push({ bytes, request: index === buffers.length - 1 ? request : undefined });
      });
      this.#addQueued(size);
      this.#session.protocol.resume(this.#id);
    });
    return request;
  }
  #addQueued(size) {
    this.#queueSize += size;
    this.#session.memory += size;
  }
  shutdown() {
    if (this.isDestroyed) return UV_EPIPE;
    this.#session.outgoing.inScope(() => {
      this.#isWritable = false;
      this.#session.protocol.resume(this.#id);
    });
    // It is done already.
    return 1;
  }
  end(request, status) {
    this.call(this.settle, request, status);
  }
  /** What of the body can go out now, for the protocol. */
  body(room) {
    for (;;) {
      while (this.#queue[0]?.bytes.length === 0) {
        const { request } = this.#queue.shift();
        if (request !== undefined) this.end(request, 0);
      }
      const size = Math.min(this.#queueSize, room);
      const isLast = size === this.#queueSize && !this.#isWritable;
      if (size === 0 && this.#isWritable) {
        this.onWantsWrite?.(room);
        if (this.#queueSize > 0 || !this.#isWritable) continue;
        return undefined;
      }
      this.#addQueued(-size);
      const hasTrailers = isLast && this.#hasTrailers && !this.isDestroyed;
      if (hasTrailers) {
        this.#hasTrailers = false;
        this.call(callbacks.onTrailers);
      }
      return { size, isLast, hasTrailers };
    }
  }
  /** The first `size` bytes of what waits, for the connection. */
  takeBody(size) {
    const parts = [];
    for (let left = size; left > 0; ) {
      const [first] = this.#queue;
      const bytes = first.bytes.subarray(0, left);
      left -= bytes.length;
      if (bytes.length === first.bytes.length) parts.push(Object.assign(this.#queue.shift(), { stream: this }));
      else {
        parts.push({ bytes });
        first.bytes = first.bytes.subarray(bytes.length);
      }
    }
    return parts;
  }

  // Its end.

  rstStream(code) {
    this.#code = code;
    const session = this.#session;
    const isRefusal = code === NGHTTP2_REFUSED_STREAM;
    const mustWait = session.isReceiving
      ? code !== NGHTTP2_ENHANCE_YOUR_CALM && !isRefusal
      : session.outgoing.isInScope && code === NGHTTP2_CANCEL;
    if (mustWait) return void session.outgoing.pendingResets.add(this.#id);
    // What the program wrote goes out before, if it can.
    const goesAtOnce = session.isReceiving || (session.outgoing.isInScope && isRefusal);
    if (!goesAtOnce && !session.outgoing.flush()) return void session.outgoing.pendingResets.add(this.#id);
    this.flushReset();
  }
  flushReset() {
    this.#session.outgoing.pendingResets.delete(this.#id);
    this.#session.outgoing.inScope(() => this.#session.protocol.reset(this.#id, this.#code));
  }
  close(code) {
    this.isClosed = true;
    this.#code = code;
  }
  destroy() {
    if (this.isDestroyed) return;
    this.isDestroyed = true;
    // What waits to be sent still has to find the stream.
    if (this.#session.isReceiving) completeForSystem(() => this.#leave());
    else this.#leave();
  }
  #leave() {
    const session = this.#session;
    if (session.outgoing.pendingResets.has(this.#id)) this.flushReset();
    if (session.streams.delete(this.#id)) {
      this.#unread = [];
      session.memory -= STREAM_SIZE + this.#headersSize + this.#keptHeadersSize;
      session.releaseUnread(this.#unreadMemory);
    }
    completeForSystem(() => {
      session.memory -= this.#queueSize;
      this.#queueSize = 0;
      for (const { request } of this.#queue.splice(0)) if (request !== undefined) this.end(request, UV_ECANCELED);
    });
  }

  refreshState() {
    const { protocol } = this.#session;
    streamState.set(protocol.streamState(this.#id));
  }
}

module.exports = { Http2Stream, streamState, headersOf, STREAM_SIZE };
