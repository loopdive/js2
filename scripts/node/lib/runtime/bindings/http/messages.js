// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * HTTP/1 messages out of the bytes of a connection, as strict as Node's parser (llhttp 9.4) and with its words for what
 * is wrong.
 */
const { library } = requireBuiltin;
const { AGAIN, LF, CR, LARGEST_LENGTH, LENIENT, ParseFailure, states } = library.internalBinding("http/grammar");
library.internalBinding("http/start-line");
library.internalBinding("http/fields");
library.internalBinding("http/body");
const LONGEST_EXTENSIONS = 16384;
/** The methods of a message of RTSP: those that are of nothing else, and the others. */
const RTSP_ONLY = "DESCRIBE ANNOUNCE SETUP PLAY PAUSE TEARDOWN GET_PARAMETER SET_PARAMETER REDIRECT RECORD FLUSH".split(
  " ",
);
const RTSP_TOO = ["OPTIONS", "GET", "POST"];

const isBlank = (character) => character === " " || character === "\t";
/** A regular expression for the end would start again at each blank within. */
function trimmed(text) {
  let start = 0;
  let end = text.length;
  while (start < end && isBlank(text[start])) start++;
  while (end > start && isBlank(text[end - 1])) end--;
  return text.slice(start, end);
}

/**
 * Tells `sink` of each message: `onMessageBegin`, `onHeader(name, value)`, `onHeadersComplete`, which answers whether
 * the message has a body (`1` for none, `2` for another protocol after it), `onBody(start, end)`, `onMessageComplete`. Its
 * `join(parts)` makes one of the bytes that came through `readNext`.
 */
class MessageParser {
  constructor(sink, methods) {
    this.sink = sink;
    this.methods = methods;
  }

  start(isRequest, leniency, largestHeaders) {
    this.isRequest = isRequest;
    this.leniency = leniency;
    this.largestHeaders = largestHeaders;
    this.failure = undefined;
    this.isPaused = false;
    this.upgrade = false;
    this.text = "";
    this.state = states.begin;
  }

  /** Reads `bytes`; the number of those that it took, all of them unless another protocol follows. */
  execute(bytes) {
    this.bytes = bytes;
    this.at = 0;
    if (this.isPaused) throw new ParseFailure("PAUSED", "Paused", 0);
    if (this.failure !== undefined) throw this.failure;
    this.isStopped = false;
    this.next = [];
    try {
      while (this.at < bytes.length && !this.isStopped) if (this.state(this, bytes[this.at]) !== AGAIN) this.at++;
    } catch (reason) {
      this.failure =
        reason instanceof ParseFailure ? reason : new ParseFailure("JS_EXCEPTION", "JS Exception", this.at);
      throw reason;
    }
    const { at } = this;
    if (this.next.length > 0 && !this.isStopped) this.execute(this.sink.join(this.next));
    return at;
  }
  /** Bytes that come while `sink` still learns of those before them. */
  readNext(bytes) {
    this.next.push(bytes);
  }
  stop() {
    this.isStopped = true;
  }

  /** The connection has ended. */
  finish() {
    if (this.failure !== undefined) return;
    if (this.state === states.untilEnd) this.endMessage();
    else if (this.state !== states.begin && this.state !== states.closed)
      throw (this.failure = new ParseFailure("INVALID_EOF_STATE", "Invalid EOF state", 0));
  }

  fail(code, reason, offset = 0) {
    throw new ParseFailure(code, reason, this.at + offset);
  }
  allows(leniency) {
    return (this.leniency & leniency) !== 0;
  }
  addToText(byte) {
    this.track(1);
    this.text += String.fromCharCode(byte);
  }
  /** `count` more bytes of what a message starts with. */
  track(count, offset = 0) {
    this.headerSize += count;
    if (this.headerSize >= this.largestHeaders) this.failForSize(Math.min(offset, this.bytes.length - this.at));
  }
  failForSize(offset = 0) {
    this.fail("HEADER_OVERFLOW", "Header overflow", offset);
  }
  checkMethod(protocol) {
    const { method } = this;
    if (protocol === "ICE" && method !== "SOURCE")
      this.fail("INVALID_CONSTANT", "Expected SOURCE method for ICE/x.x request", 1);
    if (protocol === "RTSP" && !RTSP_ONLY.includes(method) && !RTSP_TOO.includes(method))
      this.fail("INVALID_CONSTANT", "Invalid method for RTSP/x.x request", 1);
    if (protocol === "HTTP" && RTSP_ONLY.includes(method))
      this.fail("INVALID_CONSTANT", "Invalid method for HTTP/x.x request", 1);
  }
  trackExtensions(count) {
    this.extensionSize += count;
    if (this.extensionSize > LONGEST_EXTENSIONS) this.fail("CHUNK_EXTENSIONS_OVERFLOW", "Chunk extensions overflow");
  }

  startMessage() {
    Object.assign(this, {
      headerSize: 0,
      extensionSize: 0,
      text: "",
      method: undefined,
      url: "",
      status: 0,
      statusMessage: "",
      contentLength: undefined,
      hasTransferEncoding: false,
      isChunked: false,
      isTrailer: false,
      hasBody: true,
      remaining: undefined,
      connection: { close: false, "keep-alive": false, upgrade: false },
      hasUpgradeHeader: false,
    });
    this.sink.onMessageBegin();
  }

  startValue() {
    this.header = this.text;
    this.text = "";
    this.headerKind = this.header.toLowerCase();
    const isBoth = this.allows(LENIENT.CHUNKED_LENGTH);
    if (this.headerKind === "content-length" && this.hasTransferEncoding && !isBoth)
      this.fail("INVALID_CONTENT_LENGTH", "Content-Length can't be present with Transfer-Encoding", 1);
    if (this.headerKind === "transfer-encoding" && this.contentLength !== undefined && !isBoth)
      this.fail("INVALID_TRANSFER_ENCODING", "Transfer-Encoding can't be present with Content-Length", 1);
    this.state = states.valueStart;
  }
  isStrictAboutCodings() {
    return this.isRequest && !this.allows(LENIENT.TRANSFER_ENCODING);
  }
  /** What came of a value since `start` can already be wrong. */
  checkValue(start) {
    const offset = start - this.at;
    if (this.headerKind === "content-length") {
      const [digits] = /^\d*/.exec(this.text);
      const isTooLarge = Number(digits) >= LARGEST_LENGTH;
      const isWrong = !/^\d*[ \t]*$/.test(this.text);
      const added = this.at - start;
      const before = this.text.length - added;
      if (isTooLarge) this.fail("INVALID_CONTENT_LENGTH", "Content-Length overflow", offset + 20 - before);
      if (isWrong) {
        const at = /^\d*[ \t]*/.exec(this.text)[0].length;
        const wrong = /[^ \t\d]/.exec(this.text)?.index === at ? at : digits.length + 1;
        this.fail("INVALID_CONTENT_LENGTH", "Invalid character in Content-Length", offset + wrong - before);
      }
    }
    if (this.headerKind !== "transfer-encoding" || !this.isStrictAboutCodings()) return;
    const end = /(?:^|,)[ \t]*chunked[ \t]*,/i.exec(this.text);
    if (end === null) return;
    const before = this.text.length - (this.at - start);
    this.fail(
      "INVALID_TRANSFER_ENCODING",
      "Invalid `Transfer-Encoding` header value",
      offset + end.index + end[0].length - before,
    );
  }
  endValue() {
    const { text } = this;
    const value = trimmed(text);
    this.text = "";
    const { headerKind } = this;
    if (headerKind === "content-length") {
      if (value === "") this.fail("INVALID_CONTENT_LENGTH", "Empty Content-Length");
      this.contentLength = Number(value);
    } else if (headerKind === "transfer-encoding") {
      if (value === "") this.fail("INVALID_TRANSFER_ENCODING", "Empty Transfer-Encoding");
      this.hasTransferEncoding = true;
      this.isChunked = /(?:^|,)[ \t]*chunked *$/i.test(text);
    } else if (headerKind === "upgrade") this.hasUpgradeHeader = value !== "";
    else if (headerKind === "connection" || headerKind === "proxy-connection")
      for (const token of value.toLowerCase().split(",")) {
        const word = trimmed(token);
        if (word in this.connection) this.connection[word] = true;
      }
    this.sink.onHeader(this.header, value);
  }

  /** The empty line after the headers, or after those that follow the last chunk. */
  endHeaders() {
    if (this.isTrailer) {
      this.endMessage();
      return;
    }
    const canUpgrade = this.isRequest || this.status === 101;
    this.upgrade =
      this.hasUpgradeHeader && this.connection.upgrade ? canUpgrade : this.isRequest && this.method === "CONNECT";
    const answer = this.sink.onHeadersComplete();
    if (answer === 2) this.upgrade = true;
    if (answer === 1 || answer === 2) this.hasBody = false;
    this.headerSize = 0;
    this.startBody();
  }
  startBody() {
    const announcesBody = this.isChunked || this.contentLength > 0;
    const isOver = this.upgrade && (this.method === "CONNECT" || !this.isRequest || !this.hasBody || !announcesBody);
    if (isOver || !this.hasBody || this.isBodyless()) this.endMessage();
    else if (this.isChunked) this.startChunkSize();
    else if (this.hasTransferEncoding) {
      if (this.isRequest && !this.allows(LENIENT.CHUNKED_LENGTH | LENIENT.TRANSFER_ENCODING))
        this.fail("INVALID_TRANSFER_ENCODING", "Request has invalid `Transfer-Encoding`");
      this.state = states.untilEnd;
    } else if (this.contentLength > 0) {
      this.remaining = this.contentLength;
      this.state = states.body;
    } else if (this.needsEnd()) this.state = states.untilEnd;
    else this.endMessage();
  }
  /** Whether it is a response that never has a body, whatever its headers say. */
  isBodyless() {
    const { status } = this;
    return (status >= 100 && status < 200) || status === 204 || status === 304;
  }
  /** Whether only the end of the connection ends the message. */
  needsEnd() {
    if (this.isRequest || !this.hasBody || this.isBodyless()) return false;
    return !this.isChunked && (this.hasTransferEncoding || this.contentLength === undefined);
  }
  shouldKeepAlive() {
    const isPersistent = this.major > 0 && this.minor > 0;
    return (isPersistent ? !this.connection.close : this.connection["keep-alive"]) && !this.needsEnd();
  }

  startChunkSize() {
    this.remaining = undefined;
    this.state = states.chunkSize;
  }
  endChunkLine(byte, part, offset = 0) {
    if (byte === LF && !this.allows(LENIENT.OPTIONAL_CR_BEFORE_LF))
      this.fail("CR_EXPECTED", `Missing expected CR after chunk ${part}`, offset);
    this.state = states.chunkFeed;
    return byte === LF ? AGAIN : undefined;
  }
  startChunk() {
    this.state = this.remaining === 0 ? states.field : states.body;
    this.isTrailer = this.remaining === 0;
  }

  endMessage() {
    const isKept = this.shouldKeepAlive() || this.allows(LENIENT.KEEP_ALIVE);
    const hasSwitched = this.status === 101 && !this.upgrade;
    this.state = hasSwitched ? states.switched : isKept ? states.begin : states.closed;
    // The rest is for whom the program gives the connection to.
    if (this.upgrade || this.status === 101) this.stop();
    this.sink.onMessageComplete();
  }
}

module.exports = { MessageParser };
