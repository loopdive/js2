// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * HTTP/1 messages out of the bytes of a connection, as strict as Node's parser (llhttp 9.4) and with its words for what
 * is wrong. A state is a function that gets the parser and the byte at `at`; it answers `AGAIN` where the next state
 * looks at the same byte, or has moved `at` itself.
 */
const AGAIN = true;
const [TAB, LF, CR, SPACE, COMMA, SLASH, COLON, SEMICOLON] = [9, 10, 13, 32, 44, 47, 58, 59];
const [QUOTE, HASH, ASTERISK, DOT, EQUALS, QUESTION, BACKSLASH] = [34, 35, 42, 46, 61, 63, 92];
const LONGEST_EXTENSIONS = 16384;
const LARGEST_LENGTH = 2 ** 64;
/** Those that say where a message ends. */
const FRAMING_HEADERS = ["connection", "content-length", "proxy-connection", "transfer-encoding", "upgrade"];
const VERSIONS = ["0.9", "1.0", "1.1", "2.0"];
/** What a message can be of, and with which methods. */
const PROTOCOLS = ["HTTP", "RTSP", "ICE"];
const RTSP_ONLY = "DESCRIBE ANNOUNCE SETUP PLAY PAUSE TEARDOWN GET_PARAMETER SET_PARAMETER REDIRECT RECORD FLUSH".split(
  " ",
);
const RTSP_TOO = ["OPTIONS", "GET", "POST"];

const LENIENT = {
  HEADERS: 1,
  CHUNKED_LENGTH: 2,
  KEEP_ALIVE: 4,
  TRANSFER_ENCODING: 8,
  VERSION: 16,
  DATA_AFTER_CLOSE: 32,
  OPTIONAL_LF_AFTER_CR: 64,
  OPTIONAL_CRLF_AFTER_CHUNK: 128,
  OPTIONAL_CR_BEFORE_LF: 256,
  SPACES_AFTER_CHUNK_SIZE: 512,
  HEADER_VALUE_RELAXED: 1024,
};

/** What is wrong with a message, found at the byte `at` of what was given. */
class ParseFailure {
  constructor(code, reason, at) {
    this.code = `HPE_${code}`;
    this.reason = reason;
    this.at = at;
  }
}

const isLineEnd = (byte) => byte === CR || byte === LF;

/** By byte, whether it is among `characters` or in the range that `accepts` says. */
const tableOf = (accepts) => Uint8Array.from({ length: 256 }, (_, byte) => (accepts(byte) ? 1 : 0));
const isAlphanumeric = (byte) => /[0-9A-Za-z]/.test(String.fromCharCode(byte));
const IN_TOKEN = tableOf(
  (byte) => byte < 128 && (isAlphanumeric(byte) || "!#$%&'*+-.^_`|~".includes(String.fromCharCode(byte))),
);
const IN_VALUE = tableOf((byte) => byte === TAB || (byte >= SPACE && byte !== 127));
const IN_LINE = tableOf((byte) => !isLineEnd(byte));
const IN_RELAXED_VALUE = tableOf((byte) => byte !== 0 && !isLineEnd(byte));
const IN_URL = tableOf((byte) => byte > SPACE && byte < 127);
const IN_EXTENSION_VALUE = IN_TOKEN;
const IN_QUOTES = tableOf(
  (byte) => byte === TAB || (byte >= SPACE && byte !== 127 && byte !== QUOTE && byte !== BACKSLASH),
);

const isDigit = (byte) => byte >= 48 && byte <= 57;
const isLetter = (byte) => (byte | 32) >= 97 && (byte | 32) <= 122;
function hexDigit(byte) {
  if (isDigit(byte)) return byte - 48;
  return (byte | 32) >= 97 && (byte | 32) <= 102 ? (byte | 32) - 87 : -1;
}

function joined(parts) {
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}
const trimmed = (text) => text.replace(/^[ \t]+|[ \t]+$/g, "");

/** Adds the bytes from `at` that `table` has to `text`; whether another one follows them. */
function collect(parser, table) {
  const { bytes } = parser;
  const start = parser.at;
  let end = start;
  while (end < bytes.length && table[bytes[end]]) end++;
  parser.track(end - start, end - start + 1);
  let text = "";
  for (let index = start; index < end; index++) text += String.fromCharCode(bytes[index]);
  parser.text += text;
  parser.at = end;
  return end < bytes.length;
}

/** A state for the LF after a CR; without one the byte belongs to `next` where that is allowed. */
const lineFeed = (next, code, reason) => (parser, byte) => {
  if (byte === LF) {
    parser.at++;
    return next(parser, true);
  }
  if (!parser.allows(LENIENT.OPTIONAL_LF_AFTER_CR)) parser.fail(code, reason);
  return next(parser, false);
};
/** The same where only the state changes. */
const lineFeedBefore = (state, code, reason) =>
  lineFeed(
    (parser) => {
      parser.state = state();
      return AGAIN;
    },
    code,
    reason,
  );

const states = {
  begin(parser, byte) {
    if (isLineEnd(byte)) return;
    parser.startMessage();
    parser.state = parser.isRequest ? states.method : states.protocol;
    return AGAIN;
  },

  method(parser, byte) {
    const { methods } = parser;
    if (byte === SPACE && methods.includes(parser.text)) {
      parser.method = parser.text;
      parser.text = "";
      parser.state = states.urlStart;
      return;
    }
    const longer = parser.text + String.fromCharCode(byte);
    if (!methods.some((method) => method.startsWith(longer)))
      parser.fail(
        "INVALID_METHOD",
        methods.includes(parser.text) ? "Expected space after method" : "Invalid method encountered",
      );
    parser.text = longer;
  },

  urlStart(parser, byte) {
    if (byte === SPACE) return;
    if (byte === TAB || isLineEnd(byte)) parser.fail("INVALID_URL", "Invalid characters in url", 1);
    if (parser.method === "CONNECT") parser.state = states.urlHost;
    else if (byte === SLASH || byte === ASTERISK) parser.state = states.url;
    else if (isLetter(byte)) parser.state = states.urlSchema;
    else parser.fail("INVALID_URL", "Unexpected start char in url");
    parser.urlPart = "path";
    return AGAIN;
  },
  urlSchema(parser, byte) {
    if (byte === SPACE || byte === TAB || isLineEnd(byte)) parser.fail("INVALID_URL", "Invalid characters in url", 1);
    if (!isLetter(byte) && byte !== COLON) parser.fail("INVALID_URL", "Unexpected char in url schema");
    if (byte === COLON) parser.state = states.urlSlashes;
    parser.addToText(byte);
  },
  urlSlashes(parser, byte) {
    if (parser.text.endsWith(":") && (byte === SPACE || byte === TAB || isLineEnd(byte)))
      parser.fail("INVALID_URL", "Invalid characters in url", 1);
    if (byte !== SLASH) parser.fail("INVALID_URL", "Unexpected char in url schema");
    parser.addToText(byte);
    if (parser.text.endsWith("//")) parser.state = states.urlHost;
  },
  /** `//host` after a schema, or the `host:port` of `CONNECT`. */
  urlHost(parser, byte) {
    if (byte === SPACE || isLineEnd(byte)) return states.urlEnd(parser, byte);
    if (byte === TAB) parser.fail("INVALID_URL", "Invalid characters in url", 1);
    if (!IN_URL[byte] || byte === HASH || byte === QUOTE) parser.fail("INVALID_URL", "Unexpected char in url server");
    parser.addToText(byte);
    if (byte === SLASH && !/^[^/]*\/{1,2}$/.test(parser.text)) parser.state = states.url;
    else if (byte === QUESTION) {
      parser.state = states.url;
      parser.urlPart = "query";
    }
  },
  url(parser) {
    if (!collect(parser, IN_URL)) return AGAIN;
    const byte = parser.bytes[parser.at];
    if (byte === SPACE || isLineEnd(byte)) return states.urlEnd(parser, byte);
    if (byte === TAB) parser.fail("INVALID_URL", "Invalid characters in url", 1);
    if (parser.text.includes("#")) parser.urlPart = "fragment start";
    else if (parser.text.includes("?")) parser.urlPart = "query";
    return parser.fail("INVALID_URL", `Invalid char in url ${parser.urlPart}`);
  },
  urlEnd(parser, byte) {
    parser.url = parser.text;
    parser.text = "";
    if (byte === SPACE) {
      parser.state = states.protocol;
      return;
    }
    // A request of HTTP/0.9 ends here.
    [parser.major, parser.minor] = [0, 9];
    parser.state = byte === CR ? states.urlFeed : states.headerStart;
  },
  urlFeed(parser, byte) {
    if (byte !== LF) parser.fail("INVALID_URL", "Expected CRLF");
    parser.state = states.headerStart;
  },

  protocol(parser, byte) {
    if (byte === SPACE && parser.text === "" && parser.isRequest) return;
    if (parser.text === "" && parser.isRequest && byte === TAB)
      parser.fail("INVALID_URL", "Invalid characters in url", 1);
    const known = parser.isRequest ? PROTOCOLS : [PROTOCOLS[0]];
    const longer = parser.text + String.fromCharCode(byte);
    if (!known.some((protocol) => `${protocol}/`.startsWith(longer)))
      parser.fail("INVALID_CONSTANT", "Expected HTTP/, RTSP/ or ICE/");
    parser.text = longer;
    if (byte === SLASH) parser.state = states.major;
    else if (parser.isRequest) parser.checkMethod(longer);
  },
  major(parser, byte) {
    if (!isDigit(byte)) parser.fail("INVALID_VERSION", "Invalid major version");
    parser.major = byte - 48;
    parser.state = states.dot;
  },
  dot(parser, byte) {
    if (byte !== DOT) parser.fail("INVALID_VERSION", "Expected dot");
    parser.state = states.minor;
  },
  minor(parser, byte) {
    if (!isDigit(byte)) parser.fail("INVALID_VERSION", "Invalid minor version");
    parser.minor = byte - 48;
    parser.text = "";
    if (!VERSIONS.includes(`${parser.major}.${parser.minor}`) && !parser.allows(LENIENT.VERSION))
      parser.fail("INVALID_VERSION", "Invalid HTTP version", 1);
    parser.state = parser.isRequest ? states.requestLineEnd : states.statusStart;
  },
  requestLineEnd(parser, byte) {
    if (byte === CR) parser.state = states.requestLineFeed;
    else if (byte === LF && parser.allows(LENIENT.OPTIONAL_CR_BEFORE_LF)) parser.state = states.headerStart;
    else parser.fail("INVALID_VERSION", "Expected CRLF after version", byte === LF ? 1 : 0);
  },

  statusStart(parser, byte) {
    if (byte !== SPACE) parser.fail("INVALID_VERSION", "Expected space after version");
    parser.state = states.status;
  },
  status(parser, byte) {
    if (!isDigit(byte)) parser.fail("INVALID_STATUS", "Invalid status code");
    parser.addToText(byte);
    if (parser.text.length < 3) return;
    parser.status = Number(parser.text);
    parser.text = "";
    parser.state = states.statusEnd;
  },
  statusEnd(parser, byte) {
    const isEnd = byte === CR || (byte === LF && parser.allows(LENIENT.OPTIONAL_CR_BEFORE_LF));
    if (byte !== SPACE && !isEnd) parser.fail("INVALID_STATUS", "Invalid response status", byte === LF ? 1 : 0);
    parser.state = states.statusMessage;
    return byte === SPACE ? undefined : AGAIN;
  },
  statusMessage(parser) {
    if (!collect(parser, IN_LINE)) return AGAIN;
    const byte = parser.bytes[parser.at];
    if (byte === LF && !parser.allows(LENIENT.OPTIONAL_CR_BEFORE_LF))
      parser.fail("CR_EXPECTED", "Missing expected CR after response line", 1);
    parser.statusMessage = parser.text;
    parser.text = "";
    parser.state = byte === CR ? states.startLineFeed : states.headerStart;
  },
  requestLineFeed: lineFeedBefore(() => states.headerStart, "STRICT", "Expected CRLF after version"),
  startLineFeed: lineFeedBefore(() => states.headerStart, "STRICT", "Expected LF after CR"),

  headerStart(parser, byte) {
    if (byte === SPACE) {
      if (!parser.allows(LENIENT.HEADERS)) parser.fail("UNEXPECTED_SPACE", "Unexpected space after start line", 1);
      return;
    }
    parser.state = states.field;
    return AGAIN;
  },
  field(parser, first) {
    if (parser.text === "" && first === CR) {
      parser.state = states.headersFeed;
      return;
    }
    if (parser.text === "" && first === LF) {
      if (!parser.allows(LENIENT.OPTIONAL_CR_BEFORE_LF))
        parser.fail("INVALID_HEADER_TOKEN", "Invalid header field char", 1);
      parser.at++;
      parser.endHeaders();
      return AGAIN;
    }
    if (!collect(parser, IN_TOKEN)) return AGAIN;
    const byte = parser.bytes[parser.at];
    if (byte === SPACE && FRAMING_HEADERS.includes(parser.text.toLowerCase())) {
      if (!parser.allows(LENIENT.HEADERS)) parser.fail("INVALID_HEADER_TOKEN", "Invalid header field char", 1);
      parser.state = states.colon;
      return;
    }
    if (byte !== COLON || parser.text === "") parser.fail("INVALID_HEADER_TOKEN", "Invalid header token");
    parser.startValue();
    parser.at++;
    return AGAIN;
  },
  colon(parser, byte) {
    if (byte === SPACE) return;
    if (byte !== COLON) parser.fail("INVALID_HEADER_TOKEN", "Invalid header field char", 1);
    parser.startValue();
  },
  headersFeed: lineFeed(
    (parser) => {
      parser.endHeaders();
      return AGAIN;
    },
    "STRICT",
    "Expected LF after headers",
  ),
  valueStart(parser, byte) {
    if (byte === SPACE || byte === TAB) return;
    if (byte === LF && !parser.allows(LENIENT.OPTIONAL_CR_BEFORE_LF))
      parser.fail("INVALID_HEADER_TOKEN", "Invalid header value char", 1);
    if (parser.headerKind === "content-length" && parser.contentLength !== undefined && !isLineEnd(byte))
      parser.fail("UNEXPECTED_CONTENT_LENGTH", "Duplicate Content-Length");
    // Whoever stands before this program could take another coding for the last one.
    if (parser.headerKind === "transfer-encoding" && parser.isChunked && parser.isStrictAboutCodings())
      parser.fail("INVALID_TRANSFER_ENCODING", "Invalid `Transfer-Encoding` header value", 1);
    parser.state = states.value;
    return AGAIN;
  },
  value(parser) {
    const table = parser.allows(LENIENT.HEADERS)
      ? IN_LINE
      : parser.allows(LENIENT.HEADER_VALUE_RELAXED)
        ? IN_RELAXED_VALUE
        : IN_VALUE;
    const start = parser.at;
    const isEnded = collect(parser, table);
    parser.checkValue(start);
    if (!isEnded) return AGAIN;
    const byte = parser.bytes[parser.at];
    const isEnd = byte === CR || (byte === LF && parser.allows(LENIENT.OPTIONAL_CR_BEFORE_LF));
    if (!isEnd && byte === LF) parser.fail("CR_EXPECTED", "Missing expected CR after header value");
    if (!isEnd && parser.headerKind === "content-length")
      parser.fail("INVALID_CONTENT_LENGTH", "Invalid character in Content-Length");
    if (!isEnd) parser.fail("INVALID_HEADER_TOKEN", "Invalid header value char");
    parser.state = byte === CR ? states.valueFeed : states.afterValue;
  },
  valueFeed(parser, byte) {
    if (byte !== LF) {
      if (parser.text === "") parser.fail("STRICT", "Expected LF after CR");
      parser.fail("LF_EXPECTED", "Missing expected LF after header value");
    }
    parser.state = states.afterValue;
  },
  afterValue(parser, byte) {
    if (byte === SPACE || byte === TAB) {
      if (!parser.allows(LENIENT.HEADERS))
        if (parser.text === "") parser.fail("INVALID_HEADER_TOKEN", "Invalid header value char", 1);
        else parser.fail("INVALID_HEADER_TOKEN", "Unexpected whitespace after header value");
      parser.state = states.value;
      return AGAIN;
    }
    parser.endValue();
    parser.state = states.field;
    return AGAIN;
  },

  body(parser) {
    const { bytes, at } = parser;
    const end = Math.min(bytes.length, at + parser.remaining);
    parser.at = end;
    parser.remaining -= end - at;
    // What a program throws comes after the parser has moved on.
    if (parser.remaining === 0) parser.state = parser.isChunked ? states.chunkDataEnd : states.messageEnd;
    parser.sink.onBody(at, end);
    if (parser.state === states.messageEnd) parser.endMessage();
    return AGAIN;
  },
  chunkSize(parser, byte) {
    const digit = hexDigit(byte);
    if (digit >= 0) {
      parser.remaining = (parser.remaining ?? 0) * 16 + digit;
      if (parser.remaining >= LARGEST_LENGTH) parser.fail("INVALID_CHUNK_SIZE", "Chunk size overflow", 1);
      return;
    }
    if (parser.remaining === undefined) parser.fail("INVALID_CHUNK_SIZE", "Invalid character in chunk size");
    parser.state = states.chunkSizeEnd;
    return AGAIN;
  },
  chunkSizeEnd(parser, byte) {
    if (byte === SPACE && parser.allows(LENIENT.SPACES_AFTER_CHUNK_SIZE)) return;
    if (byte === SEMICOLON) {
      parser.state = states.extensionStart;
      parser.trackExtensions(1);
      return;
    }
    if (!isLineEnd(byte)) parser.fail("INVALID_CHUNK_SIZE", "Invalid character in chunk size", byte === SPACE ? 1 : 0);
    return parser.endChunkLine(byte, "size", 1);
  },
  extensionStart(parser, byte) {
    if (byte === SPACE || isLineEnd(byte)) parser.fail("STRICT", "Invalid character in chunk extensions", 1);
    parser.state = states.extensionName;
    return AGAIN;
  },
  extensionName(parser, byte) {
    parser.trackExtensions(1);
    if (IN_TOKEN[byte]) return;
    if (byte === EQUALS) parser.state = states.extensionValue;
    else if (byte === SEMICOLON) parser.state = states.extensionStart;
    else if (isLineEnd(byte)) return parser.endChunkLine(byte, "extension name");
    else parser.fail("STRICT", "Invalid character in chunk extensions name", 1);
  },
  extensionValue(parser, byte) {
    parser.trackExtensions(1);
    if (IN_EXTENSION_VALUE[byte]) return;
    if (byte === QUOTE) parser.state = states.extensionQuote;
    else if (byte === SEMICOLON) parser.state = states.extensionStart;
    else if (isLineEnd(byte)) return parser.endChunkLine(byte, "extension value");
    else parser.fail("STRICT", "Invalid character in chunk extensions value", 1);
  },
  extensionQuote(parser, byte) {
    parser.trackExtensions(1);
    if (byte === QUOTE) parser.state = states.extensionQuoteEnd;
    else if (byte === BACKSLASH) parser.state = states.extensionEscape;
    else if (!IN_QUOTES[byte]) parser.fail("STRICT", "Invalid character in chunk extensions quoted value", 1);
  },
  extensionEscape(parser, byte) {
    parser.trackExtensions(1);
    if (!IN_VALUE[byte]) parser.fail("STRICT", "Invalid quoted-pair in chunk extensions quoted value", 1);
    parser.state = states.extensionQuote;
  },
  extensionQuoteEnd(parser, byte) {
    if (byte === SEMICOLON) parser.state = states.extensionStart;
    else if (isLineEnd(byte)) return parser.endChunkLine(byte, "extension value");
    else parser.fail("STRICT", "Invalid character in chunk extensions quote value");
  },
  chunkFeed: lineFeed(
    (parser) => {
      parser.extensionSize = 0;
      parser.startChunk();
      return AGAIN;
    },
    "STRICT",
    "Expected LF after chunk size",
  ),
  chunkDataEnd(parser, byte) {
    if (byte === CR) {
      parser.state = states.chunkDataFeed;
      return;
    }
    if (byte === LF && parser.allows(LENIENT.OPTIONAL_CR_BEFORE_LF)) {
      parser.startChunkSize();
      return;
    }
    if (byte === LF) parser.fail("CR_EXPECTED", "Missing expected CR after chunk data", 1);
    if (!parser.allows(LENIENT.OPTIONAL_CRLF_AFTER_CHUNK)) parser.fail("STRICT", "Expected LF after chunk data", 0);
    parser.startChunkSize();
    return AGAIN;
  },
  chunkDataFeed: lineFeed(
    (parser) => {
      parser.startChunkSize();
      return AGAIN;
    },
    "STRICT",
    "Expected LF after chunk data",
  ),
  untilEnd(parser) {
    const { at, bytes } = parser;
    parser.at = bytes.length;
    parser.sink.onBody(at, bytes.length);
    return AGAIN;
  },
  messageEnd() {},
  /** The other end speaks another protocol, though its message did not say which. */
  switched(parser) {
    parser.state = states.begin;
    return AGAIN;
  },

  closed(parser, byte) {
    if (!isLineEnd(byte) && !parser.allows(LENIENT.DATA_AFTER_CLOSE))
      parser.fail("CLOSED_CONNECTION", "Data after `Connection: close`", 1);
  },
};

/**
 * Tells `sink` of each message: `onMessageBegin`, `onHeader(name, value)`, `onHeadersComplete`, which answers whether
 * the message has a body (`1` for none, `2` for another protocol after it), `onBody(start, end)`, `onMessageComplete`.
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
    if (this.next.length > 0 && !this.isStopped) this.execute(joined(this.next));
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
    if (isOver || !this.hasBody) this.endMessage();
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
  /** Whether only the end of the connection ends the message. */
  needsEnd() {
    const { status } = this;
    if (this.isRequest || (status >= 100 && status < 200) || status === 204 || status === 304 || !this.hasBody)
      return false;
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

module.exports = { LENIENT, MessageParser, ParseFailure };
