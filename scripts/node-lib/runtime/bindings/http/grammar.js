// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * What the states of `messages.js` share. A state is a function that gets the parser and the byte at `at`; it answers
 * `AGAIN` where the next state looks at the same byte, or has moved `at` itself.
 */
const AGAIN = true;
const [TAB, LF, CR, SPACE, SLASH, COLON, SEMICOLON] = [9, 10, 13, 32, 47, 58, 59];
const [QUOTE, HASH, ASTERISK, DOT, EQUALS, QUESTION, BACKSLASH] = [34, 35, 42, 46, 61, 63, 92];
const LARGEST_LENGTH = 2 ** 64;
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
const isDigit = (byte) => byte >= 48 && byte <= 57;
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

/** By name, from `start-line.js`, `fields.js` and `body.js`. */
const states = {};

module.exports = {
  AGAIN,
  TAB,
  LF,
  CR,
  SPACE,
  SLASH,
  COLON,
  SEMICOLON,
  QUOTE,
  HASH,
  ASTERISK,
  DOT,
  EQUALS,
  QUESTION,
  BACKSLASH,
  LARGEST_LENGTH,
  LENIENT,
  ParseFailure,
  isLineEnd,
  tableOf,
  IN_TOKEN,
  IN_VALUE,
  IN_LINE,
  IN_RELAXED_VALUE,
  IN_URL,
  isDigit,
  collect,
  lineFeed,
  lineFeedBefore,
  states,
};
