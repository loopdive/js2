// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** The states of the header fields, and of those after the last chunk. */
const {
  AGAIN,
  TAB,
  LF,
  CR,
  SPACE,
  COLON,
  LENIENT,
  isLineEnd,
  IN_TOKEN,
  IN_VALUE,
  IN_LINE,
  IN_RELAXED_VALUE,
  collect,
  lineFeed,
  states,
} = requireBuiltin.library.internalBinding("http/grammar");

/** Those that say where a message ends. */
const FRAMING_HEADERS = ["connection", "content-length", "proxy-connection", "transfer-encoding", "upgrade"];

Object.assign(states, {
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
});
