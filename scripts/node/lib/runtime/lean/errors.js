// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The errors of Node that its lean modules share, with their codes and texts.

/** An error of the class `Base`, as Node's errors with a code are: `TypeError [CODE]: message` in a stack. */
function coded(Base, code, message) {
  const error = new Base(message);
  error.code = code;
  return error;
}

/** The end of Node's message about an argument of a wrong type. */
function received(value) {
  if (value === null || value === undefined) return `Received ${value}`;
  if (typeof value === "function") return `Received function ${value.name}`;
  if (typeof value === "object") return `Received an instance of ${value.constructor?.name ?? "Object"}`;
  const text = typeof value === "bigint" ? `${value}n` : String(value);
  const shown = text.length > 28 ? `${text.slice(0, 25)}...` : text;
  return `Received type ${typeof value} (${typeof value === "string" ? `'${shown}'` : shown})`;
}

/** `name`: with or without the word "argument", `kinds`: what goes with "must be". */
function wrongType(name, kinds, value) {
  const argument = name.endsWith(" argument") ? name : `"${name}" argument`;
  return coded(TypeError, "ERR_INVALID_ARG_TYPE", `The ${argument} must be ${kinds}. ${received(value)}`);
}
const outOfRange = (name, range, value) =>
  coded(
    RangeError,
    "ERR_OUT_OF_RANGE",
    `The value of "${name}" is out of range. It must be ${range}. Received ${value}`,
  );
const outOfBounds = (name) => coded(RangeError, "ERR_BUFFER_OUT_OF_BOUNDS", `"${name}" is outside of buffer bounds`);

function checkBytes(name, value) {
  if (!(value instanceof Uint8Array)) throw wrongType(name, "an instance of Buffer or Uint8Array", value);
}
/** `max`: where the numbers for `name` end. */
function checkNumber(name, value, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== "number") throw wrongType(name, "of type number", value);
  if (!(value >= 0 && value <= max)) throw outOfRange(name, `>= 0 && <= ${max}`, value);
}
function checkOffset(name, value, max) {
  if (typeof value === "number" && !Number.isInteger(value)) throw outOfRange(name, "an integer", value);
  checkNumber(name, value, max);
}

module.exports = { checkBytes, checkNumber, checkOffset, coded, outOfBounds, outOfRange, wrongType };
