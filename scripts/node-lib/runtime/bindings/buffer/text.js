// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// `src/string_bytes.cc` in JavaScript: bytes as text in the encodings of Node, and back.
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const HEX = "0123456789abcdef";

// Bytes to text.
/** The character of each byte. To look one up costs a fraction of `String.fromCharCode`. */
const CHARACTERS = Array.from({ length: 256 }, (_, byte) => String.fromCharCode(byte));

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

/** `isForUrl`: in the alphabet for URLs, without padding. */
function base64Of(bytes, isForUrl) {
  const alphabet = isForUrl ? BASE64URL : BASE64;
  const pad = isForUrl ? "" : "=";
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

// Text to bytes.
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

function utf8BytesOf(text) {
  const bytes = new Uint8Array(utf8LengthOf(text));
  let to = 0;
  for (let i = 0; i < text.length; i++) {
    let point = text.codePointAt(i);
    if (point > 0xffff) i++;
    else if (point >= 0xd800 && point < 0xe000) point = 0xfffd;
    if (point < 0x80) {
      bytes[to++] = point;
      continue;
    }
    if (point < 0x800) bytes[to++] = 0xc0 | (point >> 6);
    else {
      if (point < 0x10000) bytes[to++] = 0xe0 | (point >> 12);
      else {
        bytes[to++] = 0xf0 | (point >> 18);
        bytes[to++] = 0x80 | ((point >> 12) & 63);
      }
      bytes[to++] = 0x80 | ((point >> 6) & 63);
    }
    bytes[to++] = 0x80 | (point & 63);
  }
  return bytes;
}

function ucs2BytesOf(text) {
  const { length } = text;
  const bytes = new Uint8Array(length * 2);
  for (let i = 0; i < length; i++) {
    const unit = text.charCodeAt(i);
    bytes[i * 2] = unit;
    bytes[i * 2 + 1] = unit >> 8;
  }
  return bytes;
}

function latin1BytesOf(text) {
  const { length } = text;
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

/** Up to the first pair that is not hexadecimal. */
function hexBytesOf(text) {
  const bytes = new Uint8Array(text.length >> 1);
  for (let i = 0; i < bytes.length; i++) {
    const high = HEX.indexOf(text[i * 2].toLowerCase());
    const low = HEX.indexOf(text[i * 2 + 1].toLowerCase());
    if (high < 0 || low < 0) return bytes.slice(0, i);
    bytes[i] = high * 16 + low;
  }
  return bytes;
}

/** Both alphabets, over any character of neither, up to the padding. */
function base64BytesOf(text) {
  const bytes = new Uint8Array(Math.ceil(text.length * 0.75));
  let to = 0;
  let bits = 0;
  let group = 0;
  for (let i = 0; i < text.length && text[i] !== "="; i++) {
    const digit = Math.max(BASE64.indexOf(text[i]), BASE64URL.indexOf(text[i]));
    if (digit < 0) continue;
    group = ((group << 6) | digit) & 0xffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[to++] = group >> bits;
    }
  }
  return to === bytes.length ? bytes : bytes.slice(0, to);
}

/** The one name of an encoding, by any of its names; undefined for what is none. */
function encodingOf(name) {
  switch (`${name}`.toLowerCase()) {
    case "utf8":
    case "utf-8":
      return "utf8";
    case "latin1":
    case "binary":
      return "latin1";
    case "ucs2":
    case "ucs-2":
    case "utf16le":
    case "utf-16le":
      return "utf16le";
    case "ascii":
      return "ascii";
    case "hex":
      return "hex";
    case "base64":
      return "base64";
    case "base64url":
      return "base64url";
  }
  return undefined;
}

/** `text` as bytes in `encoding`, a name of `encodingOf`. */
function encode(text, encoding) {
  if (encoding === "utf8") return utf8BytesOf(text);
  if (encoding === "utf16le") return ucs2BytesOf(text);
  if (encoding === "hex") return hexBytesOf(text);
  return encoding === "latin1" || encoding === "ascii" ? latin1BytesOf(text) : base64BytesOf(text);
}

/** `bytes` as text in `encoding`, a name of `encodingOf`. */
function decode(bytes, encoding) {
  if (encoding === "utf8") return utf8Of(bytes);
  if (encoding === "utf16le") return ucs2Of(bytes);
  if (encoding === "hex") return hexOf(bytes);
  if (encoding === "latin1") return charactersOf(bytes, 255);
  return encoding === "ascii" ? charactersOf(bytes, 127) : base64Of(bytes, encoding === "base64url");
}

/** How many of the bytes `source` of a text fit into `room`: whole characters only. */
function fitting(source, room, encoding) {
  if (source.length <= room) return source.length;
  if (encoding === "utf16le") return room - (room % 2);
  let count = room;
  if (encoding === "utf8") while (count > 0 && (source[count] & 0xc0) === 0x80) count--;
  return count;
}

module.exports = {
  base64BytesOf,
  base64Of,
  charactersOf,
  decode,
  encode,
  encodingOf,
  fitting,
  latin1BytesOf,
  ucs2BytesOf,
  utf8At,
  utf8BytesOf,
  utf8LengthOf,
  utf8Of,
};
