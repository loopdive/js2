// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** The states of a request line and of a status line. */
const {
  AGAIN,
  TAB,
  LF,
  CR,
  SPACE,
  SLASH,
  COLON,
  QUOTE,
  HASH,
  ASTERISK,
  DOT,
  QUESTION,
  LENIENT,
  isLineEnd,
  IN_LINE,
  IN_URL,
  isDigit,
  collect,
  lineFeedBefore,
  states,
} = requireBuiltin.library.internalBinding("http/grammar");

/** What a message can be of. */
const PROTOCOLS = ["HTTP", "RTSP", "ICE"];
const VERSIONS = ["0.9", "1.0", "1.1", "2.0"];
const PREFACE_END = "\r\n\r\nSM\r\n\r\n";
const isLetter = (byte) => (byte | 32) >= 97 && (byte | 32) <= 122;

Object.assign(states, {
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
    if (parser.method === "PRI") parser.state = states.preface;
    else parser.state = parser.isRequest ? states.requestLineEnd : states.statusStart;
  },
  /** What a client of HTTP/2 starts with, for whoever can go on with it. */
  preface(parser, byte) {
    if (byte !== PREFACE_END.charCodeAt(parser.text.length))
      parser.fail("INVALID_VERSION", "Expected HTTP/2 Connection Preface");
    parser.addToText(byte);
    if (parser.text === PREFACE_END) parser.fail("PAUSED_H2_UPGRADE", "Pause on PRI/Upgrade", 1);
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
});
