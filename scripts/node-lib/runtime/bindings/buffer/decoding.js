// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Bytes as text in the encodings that most texts have.
const { utf8At } = requireBuiltin.library.internalBinding("buffer/utf8-sequence");
/** The character of each byte. To look one up costs a fraction of `String.fromCharCode`. */
const CHARACTERS = Array.from({ length: 256 }, (_, byte) => String.fromCharCode(byte));

function charactersOf(bytes, mask) {
  const { length } = bytes;
  let text = "";
  for (let i = 0; i < length; i++) text += CHARACTERS[bytes[i] & mask];
  return text;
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

module.exports = { charactersOf, utf8Of };
