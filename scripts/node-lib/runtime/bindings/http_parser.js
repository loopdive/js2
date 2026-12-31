// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// `src/node_http_parser.cc`: the parser of `http/messages.js` for Node's functions, and the list of a server's connections.
const { library } = requireBuiltin;
const { LENIENT, ParseFailure } = library.internalBinding("http/grammar");
const { MessageParser } = library.internalBinding("http/messages");
const { allMethods, methods } = library.internalBinding("http/methods");
const { currentFrame, enterProgram, fromLoop, inProgram, withFrame } = library.internalBinding("callback_scope");
const [REQUEST, RESPONSE] = [1, 2];
const [ON_BEGIN, ON_HEADERS, ON_HEADERS_COMPLETE, ON_BODY, ON_COMPLETE, ON_EXECUTE, ON_TIMEOUT] = [0, 1, 2, 3, 4, 5, 6];
/** Node gives a program so many headers at a time, less one. */
const MOST_HEADERS = 32;
const USUAL_HEADER_SIZE = 16 * 1024;

/** Ends the reading where a listener has taken an error of the program: what follows is not read. */
const PROGRAM_FAILED = Symbol("the program has thrown");

const now = () => library.internalBinding("timers").getLibuvNow();

/** The connections of a server; one without a message on its way is idle. */
class ConnectionsList {
  #all = new Set();
  add(parser) {
    this.#all.add(parser);
  }
  remove(parser) {
    this.#all.delete(parser);
  }
  all() {
    return [...this.#all];
  }
  idle() {
    return this.all().filter((parser) => parser.startedAt === undefined);
  }
  active() {
    return this.all().filter((parser) => parser.startedAt !== undefined && !parser.isExpired);
  }
  /** Those whose message takes longer than that many milliseconds, each only once. */
  expired(headersTimeout, requestTimeout) {
    const isLate = (parser, limit) => limit > 0 && parser.duration() > limit;
    const late = this.active().filter(
      (parser) => (!parser.headersCompleted() && isLate(parser, headersTimeout)) || isLate(parser, requestTimeout),
    );
    for (const parser of late) parser.isExpired = true;
    return late;
  }
}

class HTTPParser {
  #parser = new MessageParser(this.#sink(), allMethods);
  #headers = [];
  #url = "";
  #fieldCount = 0;
  #mostFields = 0;
  #hasFlushed = false;
  #hasHeaders = false;
  #isExecuting = false;
  #willPause = false;
  #connections;
  /** The stream that it reads by itself, and what `getCurrentBuffer` answers while the program hears how that went. */
  #source;
  #lastRead;
  #frame;
  /** When the message on its way began, for `ConnectionsList`. */
  startedAt;
  isExpired = false;

  #sink() {
    return {
      join: (parts) => requireBuiltin("buffer").Buffer.concat(parts),
      onMessageBegin: () => {
        this.#headers = [];
        this.#url = "";
        this.#fieldCount = 0;
        this.#hasFlushed = false;
        this.#hasHeaders = false;
        this.startedAt = now();
        this.isExpired = false;
        this.#hear(ON_BEGIN);
      },
      onHeader: (name, value) => {
        // A server can say how many it takes, by twice the count. A client's limit is for Node's own file.
        if (this.#fieldCount === 0) this.#mostFields = this.#parser.isRequest ? this.maxHeaderPairs : undefined;
        this.#fieldCount += 2;
        if (typeof this.#mostFields === "number" && this.#mostFields > 0 && this.#fieldCount > this.#mostFields)
          this.#parser.failForSize();
        if (this.#headers.length === 2 * (MOST_HEADERS - 1)) this.#flush();
        this.#headers.push(name, value);
      },
      onHeadersComplete: () => this.#endHeaders(),
      onBody: (start, end) => {
        const { bytes } = this.#parser;
        this.#call(ON_BODY, bytes.subarray(start, end));
      },
      onMessageComplete: () => {
        this.startedAt = undefined;
        if (this.#headers.length > 0) this.#flush();
        this.#hear(ON_COMPLETE);
      },
    };
  }
  /** Calls the program, whose queues wait; the connection can carry requests with other stores than this one's. */
  #hear(name, ...args) {
    return withFrame(this.#frame, () => inProgram(() => this[name]?.(...args)));
  }
  /** Calls the program so that its queues run at once, where nothing else of it does. */
  #call(name, ...args) {
    if (this[name] && !enterProgram(this.#frame, () => Reflect.apply(this[name], this, args))) throw PROGRAM_FAILED;
  }
  #flush() {
    if (!this.#hasHeaders && !this.#hasFlushed) this.#url = this.#parser.url;
    this.#call(ON_HEADERS, this.#headers, this.#url);
    this.#headers = [];
    this.#url = "";
    this.#hasFlushed = true;
  }
  #endHeaders() {
    const parser = this.#parser;
    const isRequest = parser.isRequest;
    let headers;
    let url;
    if (this.#hasFlushed) this.#flush();
    else {
      headers = this.#headers;
      this.#url = parser.url;
      if (isRequest) url = this.#url;
    }
    this.#headers = [];
    this.#fieldCount = 0;
    this.#hasHeaders = true;
    return this.#hear(
      ON_HEADERS_COMPLETE,
      parser.major,
      parser.minor,
      headers,
      isRequest ? allMethods.indexOf(parser.method) : undefined,
      url,
      isRequest ? undefined : parser.status,
      isRequest ? undefined : parser.statusMessage,
      parser.upgrade,
      parser.shouldKeepAlive(),
    );
  }

  initialize(type, resource, largestHeaders, leniency = 0, connections = undefined) {
    this.#parser.start(type === REQUEST, leniency, largestHeaders || USUAL_HEADER_SIZE);
    this.#willPause = false;
    this.#hasHeaders = false;
    this.#connections = connections;
    this.#frame = currentFrame();
    this.startedAt = connections && now();
    this.isExpired = false;
    connections?.add(this);
  }
  /** What `work` answers, or the error that Node's functions expect for a message that is wrong. */
  #attempt(work) {
    this.#isExecuting = true;
    try {
      return work();
    } catch (reason) {
      if (!(reason instanceof ParseFailure)) throw reason;
      const { code, at } = reason;
      // What follows a message that asked for another protocol is not a wrong message.
      if (this.#parser.upgrade) return at;
      const error = new Error("Parse Error");
      return Object.assign(error, { bytesParsed: at, code, reason: reason.reason });
    } finally {
      this.#isExecuting = false;
      if (this.#willPause) this.#parser.isPaused = true;
      this.#willPause = false;
    }
  }
  execute(buffer) {
    if (this.#isExecuting) {
      this.#parser.readNext(buffer);
      return buffer.length;
    }
    return this.#attempt(() => this.#parser.execute(buffer));
  }
  /** Reads what comes on `source` until `unconsume`; the program hears only of the end. */
  consume(source) {
    this.#source = source;
    source.consume(this);
  }
  unconsume() {
    this.#source?.unconsume(this);
    this.#source = undefined;
  }
  onRead(count, bytes) {
    const source = this.#source;
    if (count < 0) return source.tell(count);
    // The program can get a part of these.
    const buffer = requireBuiltin("buffer").Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
    fromLoop(() => {
      try {
        const outcome = this.execute(buffer);
        this.#lastRead = buffer;
        this.#call(ON_EXECUTE, outcome);
      } catch (error) {
        if (error !== PROGRAM_FAILED) throw error;
      } finally {
        this.#lastRead = undefined;
      }
    });
  }
  finish() {
    return this.#attempt(() => this.#parser.finish());
  }
  /** Of what it reads now. */
  getCurrentBuffer() {
    return this.#isExecuting ? this.#parser.bytes : this.#lastRead;
  }
  pause() {
    if (this.#isExecuting) this.#willPause = true;
    else this.#parser.isPaused = true;
  }
  resume() {
    this.#willPause = false;
    this.#parser.isPaused = false;
  }
  duration() {
    return this.startedAt === undefined ? 0 : now() - this.startedAt;
  }
  headersCompleted() {
    return this.#hasHeaders;
  }
  remove() {
    this.#connections?.remove(this);
  }
  close() {
    this.remove();
    this.free();
  }
  free() {
    this.#parser.stop();
  }
}

const leniencies = {
  kLenientNone: 0,
  kLenientHeaders: LENIENT.HEADERS,
  kLenientChunkedLength: LENIENT.CHUNKED_LENGTH,
  kLenientKeepAlive: LENIENT.KEEP_ALIVE,
  kLenientTransferEncoding: LENIENT.TRANSFER_ENCODING,
  kLenientVersion: LENIENT.VERSION,
  kLenientDataAfterClose: LENIENT.DATA_AFTER_CLOSE,
  kLenientOptionalLFAfterCR: LENIENT.OPTIONAL_LF_AFTER_CR,
  kLenientOptionalCRLFAfterChunk: LENIENT.OPTIONAL_CRLF_AFTER_CHUNK,
  kLenientOptionalCRBeforeLF: LENIENT.OPTIONAL_CR_BEFORE_LF,
  kLenientSpacesAfterChunkSize: LENIENT.SPACES_AFTER_CHUNK_SIZE,
  kLenientHeaderValueRelaxed: LENIENT.HEADER_VALUE_RELAXED,
};
/** What `insecureHTTPParser` allows. */
const kLenientAll = LENIENT.HEADER_VALUE_RELAXED - 1;
Object.assign(HTTPParser, {
  REQUEST,
  RESPONSE,
  kOnMessageBegin: ON_BEGIN,
  kOnHeaders: ON_HEADERS,
  kOnHeadersComplete: ON_HEADERS_COMPLETE,
  kOnBody: ON_BODY,
  kOnMessageComplete: ON_COMPLETE,
  kOnExecute: ON_EXECUTE,
  kOnTimeout: ON_TIMEOUT,
  ...leniencies,
  kLenientAll,
});

module.exports = { HTTPParser, ConnectionsList, methods, allMethods };
