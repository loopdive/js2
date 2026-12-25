// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** The states of a body and of what comes after a message. */
const {
  AGAIN,
  LF,
  CR,
  SPACE,
  SEMICOLON,
  QUOTE,
  EQUALS,
  BACKSLASH,
  LARGEST_LENGTH,
  LENIENT,
  isDigit,
  isLineEnd,
  tableOf,
  TAB,
  IN_TOKEN,
  IN_VALUE,
  lineFeed,
  states,
} = requireBuiltin.library.internalBinding("http/grammar");

function hexDigit(byte) {
  if (isDigit(byte)) return byte - 48;
  return (byte | 32) >= 97 && (byte | 32) <= 102 ? (byte | 32) - 87 : -1;
}

const IN_QUOTES = tableOf(
  (byte) => byte === TAB || (byte >= SPACE && byte !== 127 && byte !== QUOTE && byte !== BACKSLASH),
);

Object.assign(states, {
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
    if (IN_TOKEN[byte]) return;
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
});
