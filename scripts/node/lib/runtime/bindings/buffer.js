// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** `src/node_buffer.cc` in JavaScript, over the bytes of any array buffer view. */
const { library } = requireBuiltin;
const {
  base64BytesOf,
  base64Of,
  charactersOf,
  latin1BytesOf,
  ucs2BytesOf,
  decode,
  encode,
  encodingOf,
  fitting,
  utf8BytesOf,
  utf8LengthOf,
  utf8Of,
} = library.internalBinding("buffer/text");
const { utf8At } = library.internalBinding("buffer/utf8-sequence");
const { compareBytes, indexOfBytes } = library.internalBinding("buffer/search");

/** Numbers of `string_decoder.js`. */
const UTF8 = 1;
const UTF16LE = 3;

function failure(error, code) {
  error.code = code;
  return error;
}

function bytesOf(view) {
  if (!ArrayBuffer.isView(view)) throw failure(new TypeError("argument must be a buffer"), "ERR_INVALID_ARG_TYPE");
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

/** `ParseArrayIndex`. */
function indexOr(value, missing) {
  if (value === undefined) return missing;
  const index = Math.trunc(Number(value)) || 0;
  if (index < 0) throw failure(new RangeError("Index out of range"), "ERR_OUT_OF_RANGE");
  return index;
}

/** The bytes from `start` to `end` of `view`: `SLICE_START_END`. */
function slice(view, start, end) {
  const bytes = bytesOf(view);
  if (bytes.length === 0) return bytes;
  const from = indexOr(start, 0);
  const to = indexOr(end, bytes.length);
  if (from >= to) return bytes.subarray(0, 0);
  if (to > bytes.length) throw failure(new RangeError("Index out of range"), "ERR_OUT_OF_RANGE");
  return bytes.subarray(from, to);
}

/** `StringWrite`: whole characters only. */
function write(view, text, offset, length, encoding) {
  const bytes = bytesOf(view);
  if (typeof text !== "string") throw failure(new TypeError("argument must be a string"), "ERR_INVALID_ARG_TYPE");
  const from = indexOr(offset, 0);
  if (from > bytes.length)
    throw failure(new RangeError('"offset" is outside of buffer bounds'), "ERR_BUFFER_OUT_OF_BOUNDS");
  const room = Math.min(indexOr(length, bytes.length - from), bytes.length - from);
  const source = encode(text, encoding);
  const count = fitting(source, room, encoding);
  bytes.set(count === source.length ? source : source.subarray(0, count), from);
  return count;
}

function swap(view, size) {
  const bytes = bytesOf(view);
  for (let i = 0; i + size <= bytes.length; i += size) bytes.subarray(i, i + size).reverse();
  return view;
}

function validUtf8(bytes) {
  for (let i = 0; i < bytes.length; ) {
    const { length, valid } = utf8At(bytes, i);
    if (!valid) return false;
    i += length;
  }
  return true;
}

/** The bytes of an array buffer or of a view; none where the buffer is detached. */
function contentOf(value) {
  const buffer = ArrayBuffer.isView(value) ? value.buffer : value;
  if (buffer.detached === true) return new Uint8Array(0);
  return buffer === value ? new Uint8Array(value) : bytesOf(value);
}

/** The forgiving-base64 decode of the Infra Standard, with the numbers `buffer.js` expects for its errors. */
function atob(input) {
  let text = input.replace(/[\t\n\f\r ]/g, "");
  if (text.length % 4 === 0) text = text.replace(/==?$/, "");
  if (/[^A-Za-z0-9+/]/.test(text)) return -2;
  return text.length % 4 === 1 ? -1 : charactersOf(base64BytesOf(text), 255);
}

module.exports = {
  // V8's limits: a js2 program ends earlier, for lack of memory.
  kMaxLength: 9007199254740991,
  kStringMaxLength: 536870888,

  asciiSlice: (view, start, end) => decode(slice(view, start, end), "ascii"),
  latin1Slice: (view, start, end) => decode(slice(view, start, end), "latin1"),
  hexSlice: (view, start, end) => decode(slice(view, start, end), "hex"),
  ucs2Slice: (view, start, end) => decode(slice(view, start, end), "utf16le"),
  utf8Slice: (view, start, end) => decode(slice(view, start, end), "utf8"),
  base64Slice: (view, start, end) => decode(slice(view, start, end), "base64"),
  base64urlSlice: (view, start, end) => decode(slice(view, start, end), "base64url"),

  asciiWriteStatic: (view, text, offset, length) => write(view, text, offset, length, "ascii"),
  latin1WriteStatic: (view, text, offset, length) => write(view, text, offset, length, "latin1"),
  utf8WriteStatic: (view, text, offset, length) => write(view, text, offset, length, "utf8"),
  hexWrite: (view, text, offset, length) => write(view, text, offset, length, "hex"),
  ucs2Write: (view, text, offset, length) => write(view, text, offset, length, "utf16le"),
  base64Write: (view, text, offset, length) => write(view, text, offset, length, "base64"),
  base64urlWrite: (view, text, offset, length) => write(view, text, offset, length, "base64url"),

  byteLengthUtf8: utf8LengthOf,
  stringLengthUtf8: (value) => utf8Of(contentOf(value)).length,
  isAscii: (value) => contentOf(value).every((byte) => byte < 128),
  isUtf8: (value) => validUtf8(contentOf(value)),
  btoa: (input) => (/[^\0-\xff]/.test(input) ? -1 : base64Of(latin1BytesOf(input), false)),
  atob,

  compare: (left, right) => compareBytes(bytesOf(left), bytesOf(right)),
  compareOffset(source, target, targetStart, sourceStart, targetEnd, sourceEnd) {
    const from = bytesOf(source);
    const to = bytesOf(target);
    if (sourceStart > from.length)
      throw failure(new RangeError('The value of "sourceStart" is out of range.'), "ERR_OUT_OF_RANGE");
    if (targetStart > to.length)
      throw failure(new RangeError('The value of "targetStart" is out of range.'), "ERR_OUT_OF_RANGE");
    return compareBytes(from.subarray(sourceStart, sourceEnd), to.subarray(targetStart, targetEnd));
  },
  copy(source, target, targetStart, sourceStart, count) {
    bytesOf(target).set(bytesOf(source).subarray(sourceStart, sourceStart + count), targetStart);
    return count;
  },
  copyArrayBuffer(target, targetStart, source, sourceStart, count) {
    new Uint8Array(target, targetStart, count).set(new Uint8Array(source, sourceStart, count));
  },
  /** -1: nothing to fill with, -2: out of bounds; `buffer.js` makes the errors. */
  fill(view, value, start, end, encoding) {
    const bytes = bytesOf(view);
    if (start < 0 || start > end || end > bytes.length) return -2;
    if (start === end) return undefined;
    const pattern =
      typeof value === "string"
        ? encode(value, encodingOf(encoding) ?? "utf8")
        : ArrayBuffer.isView(value)
          ? bytesOf(value).slice()
          : [value & 255];
    if (pattern.length === 0) return -1;
    for (let i = start; i < end; i++) bytes[i] = pattern[(i - start) % pattern.length];
    return undefined;
  },
  indexOfNumber: (view, value, offset, forward, end) =>
    indexOfBytes(bytesOf(view), [value & 255], offset, forward, end, 1, false),
  indexOfBuffer: (view, value, offset, encoding, forward, end) =>
    indexOfBytes(bytesOf(view), bytesOf(value), offset, forward, end, encoding === UTF16LE ? 2 : 1, false),
  indexOfString(view, value, offset, encoding, forward, end) {
    const needle =
      encoding === UTF16LE ? ucs2BytesOf(value) : encoding === UTF8 ? utf8BytesOf(value) : latin1BytesOf(value);
    return indexOfBytes(bytesOf(view), needle, offset, forward, end, encoding === UTF16LE ? 2 : 1, true);
  },
  swap16: (view) => swap(view, 2),
  swap32: (view) => swap(view, 4),
  swap64: (view) => swap(view, 8),

  createUnsafeArrayBuffer: (size) => new ArrayBuffer(size),
  // Only a transfer of the buffer to another thread asks for the key.
  setDetachKey() {},
};
