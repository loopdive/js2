// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** `src/node_buffer.cc` and `src/string_bytes.cc` in JavaScript, over the bytes of any array buffer view. */
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const HEX = "0123456789abcdef";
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

/** The character of each byte. To look one up costs a fraction of `String.fromCharCode`. */
const CHARACTERS = Array.from({ length: 256 }, (_, byte) => String.fromCharCode(byte));

/** Bytes to string. */
function charactersOf(bytes, mask) {
  const { length } = bytes;
  let text = "";
  for (let i = 0; i < length; i++) text += CHARACTERS[bytes[i] & mask];
  return text;
}

function hexOf(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i++) text += HEX[bytes[i] >> 4] + HEX[bytes[i] & 15];
  return text;
}

function ucs2Of(bytes) {
  let text = "";
  for (let i = 0; i + 1 < bytes.length; i += 2) text += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8));
  return text;
}

function base64Of(bytes, alphabet, pad) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const left = bytes.length - i;
    const group = (bytes[i] << 16) | ((left > 1 ? bytes[i + 1] : 0) << 8) | (left > 2 ? bytes[i + 2] : 0);
    text += alphabet[group >> 18] + alphabet[(group >> 12) & 63];
    text += left > 1 ? alphabet[(group >> 6) & 63] : pad;
    text += left > 2 ? alphabet[group & 63] : pad;
  }
  return text;
}

/**
 * The code point that starts at `bytes[i]` and its length, as the Encoding Standard decodes UTF-8: an ill-formed
 * sequence is U+FFFD over its longest well-formed start.
 */
function utf8At(bytes, i) {
  const first = bytes[i];
  if (first < 0x80) return { point: first, length: 1, valid: true };
  const size =
    first >= 0xc2 && first < 0xe0 ? 2 : first >= 0xe0 && first < 0xf0 ? 3 : first >= 0xf0 && first < 0xf5 ? 4 : 1;
  let point = size === 1 ? 0 : first & (0x7f >> size);
  for (let k = 1; k < size; k++) {
    const next = i + k < bytes.length ? bytes[i + k] : 0;
    const low = k > 1 ? 0x80 : first === 0xe0 ? 0xa0 : first === 0xf0 ? 0x90 : 0x80;
    const high = k > 1 ? 0xbf : first === 0xed ? 0x9f : first === 0xf4 ? 0x8f : 0xbf;
    if (next < low || next > high) return { point: 0xfffd, length: k, valid: false };
    point = (point << 6) | (next & 0x3f);
  }
  return size === 1 ? { point: 0xfffd, length: 1, valid: false } : { point, length: size, valid: true };
}

function utf8Of(bytes) {
  const end = bytes.length;
  let text = "";
  for (let i = 0; i < end; ) {
    if (bytes[i] < 0x80) text += CHARACTERS[bytes[i++]];
    else {
      const { point, length } = utf8At(bytes, i);
      text += String.fromCodePoint(point);
      i += length;
    }
  }
  return text;
}

/** String to bytes. */
function utf8BytesOf(text) {
  const bytes = [];
  for (let i = 0; i < text.length; i++) {
    let point = text.codePointAt(i);
    if (point > 0xffff) i++;
    else if (point >= 0xd800 && point < 0xe000) point = 0xfffd;
    if (point < 0x80) bytes.push(point);
    else if (point < 0x800) bytes.push(0xc0 | (point >> 6), 0x80 | (point & 63));
    else if (point < 0x10000) bytes.push(0xe0 | (point >> 12), 0x80 | ((point >> 6) & 63), 0x80 | (point & 63));
    else bytes.push(0xf0 | (point >> 18), 0x80 | ((point >> 12) & 63), 0x80 | ((point >> 6) & 63), 0x80 | (point & 63));
  }
  return bytes;
}

/** How many bytes `utf8BytesOf` gives. */
function utf8LengthOf(text) {
  const units = "" + text;
  const end = units.length;
  let length = end;
  for (let i = 0; i < end; i++) {
    const unit = units.charCodeAt(i);
    if (unit < 0x80) continue;
    if (unit < 0x800) length++;
    // Two units that are one character of four bytes.
    else if (unit < 0xdc00 && unit >= 0xd800 && (units.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      length += 2;
      i++;
    } else length += 2;
  }
  return length;
}

function ucs2BytesOf(text) {
  const bytes = [];
  for (let i = 0; i < text.length; i++) bytes.push(text.charCodeAt(i) & 255, text.charCodeAt(i) >> 8);
  return bytes;
}

function latin1BytesOf(text) {
  const bytes = [];
  for (let i = 0; i < text.length; i++) bytes.push(text.charCodeAt(i) & 255);
  return bytes;
}

/** Up to the first pair that is not hexadecimal. */
function hexBytesOf(text) {
  const bytes = [];
  for (let i = 0; i + 1 < text.length; i += 2) {
    const high = HEX.indexOf(text[i].toLowerCase());
    const low = HEX.indexOf(text[i + 1].toLowerCase());
    if (high < 0 || low < 0) break;
    bytes.push(high * 16 + low);
  }
  return bytes;
}

/** Both alphabets, over any character of neither, up to the padding. */
function base64BytesOf(text) {
  const bytes = [];
  let bits = 0;
  let group = 0;
  for (let i = 0; i < text.length && text[i] !== "="; i++) {
    const digit = Math.max(BASE64.indexOf(text[i]), BASE64URL.indexOf(text[i]));
    if (digit < 0) continue;
    group = ((group << 6) | digit) & 0xffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((group >> bits) & 255);
    }
  }
  return bytes;
}

/** `StringWrite`: whole characters of `size` bytes only. */
function write(view, text, offset, length, encoded, size) {
  const bytes = bytesOf(view);
  if (typeof text !== "string") throw failure(new TypeError("argument must be a string"), "ERR_INVALID_ARG_TYPE");
  const from = indexOr(offset, 0);
  if (from > bytes.length)
    throw failure(new RangeError('"offset" is outside of buffer bounds'), "ERR_BUFFER_OUT_OF_BOUNDS");
  const room = Math.min(indexOr(length, bytes.length - from), bytes.length - from);
  const source = encoded(text);
  let count = Math.min(room, source.length);
  if (size === undefined) while (count < source.length && count > 0 && (source[count] & 0xc0) === 0x80) count--;
  else count -= count % size;
  bytes.set(count === source.length ? source : source.slice(0, count), from);
  return count;
}

function encodedBy(encoding, text) {
  if (encoding === "utf16le" || encoding === "ucs2" || encoding === "ucs-2" || encoding === "utf-16le")
    return ucs2BytesOf(text);
  if (encoding === "latin1" || encoding === "binary") return latin1BytesOf(text);
  if (encoding === "hex") return hexBytesOf(text);
  if (encoding === "base64" || encoding === "base64url") return base64BytesOf(text);
  return encoding === "ascii" ? latin1BytesOf(text) : utf8BytesOf(text);
}

function compareBytes(left, right) {
  const shared = Math.min(left.length, right.length);
  for (let i = 0; i < shared; i++) if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  return Math.sign(left.length - right.length);
}

/** `IndexOfOffset`: where a search of `length` bytes starts, -1 for nowhere. */
function searchStart(length, offset, needleLength, forward) {
  if (offset < 0) {
    if (offset + length >= 0) return length + offset;
    return forward || needleLength === 0 ? 0 : -1;
  }
  if (offset + needleLength <= length) return offset;
  if (needleLength === 0) return length;
  return forward ? -1 : length - 1;
}

/**
 * The index of `needle` before `end`, in steps of `unit` bytes: `forward` from `offset` on, else from it back. A search
 * for a string goes from whole characters to whole characters; one for bytes takes an odd offset or length as it is.
 */
function indexOfBytes(view, needle, offset, forward, end, unit, isText) {
  const bytes = bytesOf(view);
  const last = Math.min(end === undefined ? bytes.length : end, bytes.length);
  const limit = last - (last % unit);
  const start = searchStart(
    isText ? bytes.length - (bytes.length % unit) : bytes.length,
    Math.trunc(offset) || 0,
    needle.length,
    forward,
  );
  if (needle.length === 0) return Math.min(start, limit);
  if (start < 0 || needle.length < unit || needle.length > limit) return -1;
  if (forward && start + needle.length > limit) return -1;
  const compared = needle.length - (needle.length % unit);
  const from = Math.min(start, limit - compared);
  for (
    let at = forward && isText ? from + (from % unit) : from - (from % unit);
    at >= 0 && at + compared <= limit;
    at += forward ? unit : -unit
  ) {
    let matched = 0;
    while (matched < compared && bytes[at + matched] === needle[matched]) matched++;
    if (matched === compared) return at;
  }
  return -1;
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

  asciiSlice: (view, start, end) => charactersOf(slice(view, start, end), 127),
  latin1Slice: (view, start, end) => charactersOf(slice(view, start, end), 255),
  hexSlice: (view, start, end) => hexOf(slice(view, start, end)),
  ucs2Slice: (view, start, end) => ucs2Of(slice(view, start, end)),
  utf8Slice: (view, start, end) => utf8Of(slice(view, start, end)),
  base64Slice: (view, start, end) => base64Of(slice(view, start, end), BASE64, "="),
  base64urlSlice: (view, start, end) => base64Of(slice(view, start, end), BASE64URL, ""),

  asciiWriteStatic: (view, text, offset, length) => write(view, text, offset, length, latin1BytesOf, 1),
  latin1WriteStatic: (view, text, offset, length) => write(view, text, offset, length, latin1BytesOf, 1),
  utf8WriteStatic: (view, text, offset, length) => write(view, text, offset, length, utf8BytesOf),
  hexWrite: (view, text, offset, length) => write(view, text, offset, length, hexBytesOf, 1),
  ucs2Write: (view, text, offset, length) => write(view, text, offset, length, ucs2BytesOf, 2),
  base64Write: (view, text, offset, length) => write(view, text, offset, length, base64BytesOf, 1),
  base64urlWrite: (view, text, offset, length) => write(view, text, offset, length, base64BytesOf, 1),

  byteLengthUtf8: utf8LengthOf,
  stringLengthUtf8: (value) => utf8Of(contentOf(value)).length,
  isAscii: (value) => contentOf(value).every((byte) => byte < 128),
  isUtf8: (value) => validUtf8(contentOf(value)),
  btoa: (input) => (/[^\0-\xff]/.test(input) ? -1 : base64Of(latin1BytesOf(input), BASE64, "=")),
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
        ? encodedBy(encoding === undefined ? "utf8" : `${encoding}`.toLowerCase(), value)
        : ArrayBuffer.isView(value)
          ? bytesOf(value).slice()
          : [value & 255];
    if (pattern.length === 0) return -1;
    for (let i = start; i < end; i++) bytes[i] = pattern[(i - start) % pattern.length];
    return undefined;
  },
  indexOfNumber: (view, value, offset, forward, end) =>
    indexOfBytes(view, [value & 255], offset, forward, end, 1, false),
  indexOfBuffer: (view, value, offset, encoding, forward, end) =>
    indexOfBytes(view, bytesOf(value), offset, forward, end, encoding === UTF16LE ? 2 : 1, false),
  indexOfString(view, value, offset, encoding, forward, end) {
    const needle =
      encoding === UTF16LE ? ucs2BytesOf(value) : encoding === UTF8 ? utf8BytesOf(value) : latin1BytesOf(value);
    return indexOfBytes(view, needle, offset, forward, end, encoding === UTF16LE ? 2 : 1, true);
  },
  swap16: (view) => swap(view, 2),
  swap32: (view) => swap(view, 4),
  swap64: (view) => swap(view, 8),

  createUnsafeArrayBuffer: (size) => new ArrayBuffer(size),
  // Only a transfer of the buffer to another thread asks for the key.
  setDetachKey() {},
};
