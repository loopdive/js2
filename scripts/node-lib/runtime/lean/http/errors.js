// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The errors of Node that a program can meet here, with their codes and texts.

/** An error of the class `Base`, as Node's errors with a code are: `TypeError [CODE]: message` in a stack. */
function coded(Base, code, message) {
  const error = new Base(message);
  error.code = code;
  return error;
}

const headersSent = (action) =>
  coded(Error, "ERR_HTTP_HEADERS_SENT", `Cannot ${action} headers after they are sent to the client`);
const writeAfterEnd = () => coded(Error, "ERR_STREAM_WRITE_AFTER_END", "write after end");

// Regular expressions rather than loops: the compiler makes a tight loop of such a class of characters.
/** What cannot be in a token: the name of a header or a method. */
const NOT_IN_TOKEN = /[^!#$%&'*+\-.^_`|~0-9A-Za-z]/;
/** What could end a header, or is no byte. */
const NOT_IN_HEADER = /[^\t\x20-\x7e\x80-\xff]/;
const BEYOND_ASCII = /[^\x00-\x7f]/;

function checkHeaderName(name) {
  if (typeof name !== "string" || name === "" || NOT_IN_TOKEN.test(name))
    throw coded(TypeError, "ERR_INVALID_HTTP_TOKEN", `Header name must be a valid HTTP token ["${name}"]`);
}

/** Whether `value` has a character beyond ASCII; one that no header can have is refused. */
function checkHeaderValue(name, value) {
  if (value === undefined)
    throw coded(TypeError, "ERR_HTTP_INVALID_HEADER_VALUE", `Invalid value "undefined" for header "${name}"`);
  const text = "" + value;
  if (NOT_IN_HEADER.test(text))
    throw coded(TypeError, "ERR_INVALID_CHAR", `Invalid character in header content ["${name}"]`);
  return BEYOND_ASCII.test(text);
}

/** The end of Node's message about an argument of a wrong type. */
function received(value) {
  if (typeof value === "function") return `Received function ${value.name}`;
  if (typeof value !== "object") return `Received type ${typeof value} (${String(value)})`;
  return `Received an instance of ${value.constructor?.name ?? "Object"}`;
}

function checkChunk(chunk) {
  if (chunk === null) throw coded(TypeError, "ERR_STREAM_NULL_VALUES", "May not write null values to stream");
  if (typeof chunk === "string" || chunk instanceof Uint8Array) return;
  throw coded(
    TypeError,
    "ERR_INVALID_ARG_TYPE",
    `The "chunk" argument must be of type string or an instance of Buffer or Uint8Array. ${received(chunk)}`,
  );
}

module.exports = {
  BEYOND_ASCII,
  NOT_IN_HEADER,
  NOT_IN_TOKEN,
  checkChunk,
  checkHeaderName,
  checkHeaderValue,
  coded,
  headersSent,
  writeAfterEnd,
};
