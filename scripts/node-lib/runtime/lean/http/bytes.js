// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Texts and bytes. A "byte text" has one character for each byte: what comes from a connection and goes to it.
const { BEYOND_ASCII } = requireBuiltin("lean/http/errors");

/**
 * The last text of ASCII only: a program often asks for the length of a text just before it sends it. An object holds
 * it, since the compiled program looks at all variables of its modules after a new object went into one of them.
 */
const last = { ascii: "" };

function isAscii(text) {
  if (text === last.ascii) return true;
  if (BEYOND_ASCII.test(text)) return false;
  last.ascii = text;
  return true;
}

/** `text` in UTF-8, as a byte text. */
function utf8(text) {
  if (isAscii(text)) return text;
  const length = text.length;
  let at = 0;
  let bytes = "";
  while (at < length) {
    let point = text.charCodeAt(at++);
    if (point >= 0xd800 && point < 0xe000) {
      const low = point < 0xdc00 && at < length ? text.charCodeAt(at) : 0;
      if (low >= 0xdc00 && low < 0xe000) {
        point = 0x10000 + ((point - 0xd800) << 10) + (low - 0xdc00);
        at++;
      } else point = 0xfffd;
    }
    if (point < 0x80) bytes += String.fromCharCode(point);
    else {
      const last = 0x80 | (point & 63);
      if (point < 0x800) bytes += String.fromCharCode(0xc0 | (point >> 6), last);
      else {
        const second = 0x80 | ((point >> 6) & 63);
        if (point < 0x10000) bytes += String.fromCharCode(0xe0 | (point >> 12), second, last);
        else bytes += String.fromCharCode(0xf0 | (point >> 18), 0x80 | ((point >> 12) & 63), second, last);
      }
    }
  }
  return bytes;
}

const CHARACTERS = [];
for (let byte = 0; byte < 256; byte++) CHARACTERS.push(String.fromCharCode(byte));

/** The byte text of an array of bytes. */
function bytesOf(array) {
  const length = array.length;
  let bytes = "";
  for (let index = 0; index < length; index++) bytes += CHARACTERS[array[index]];
  return bytes;
}

module.exports = { bytesOf, isAscii, utf8 };
