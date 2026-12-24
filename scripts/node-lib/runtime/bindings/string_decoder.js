// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node's `enum encoding`: the index is the encoding's number.
module.exports.encodings = ["ascii", "utf8", "base64", "utf16le", "latin1", "hex", "buffer", "base64url"];
// Where its state buffer keeps what.
Object.assign(module.exports, {
  kIncompleteCharactersStart: 0,
  kIncompleteCharactersEnd: 4,
  kMissingBytes: 4,
  kBufferedBytes: 5,
  kEncodingField: 6,
  kNumFields: 7,
  kSize: 7,
});

const { encodings, kMissingBytes, kBufferedBytes, kEncodingField } = module.exports;
const SLICES = {
  utf8: "utf8Slice",
  utf16le: "ucs2Slice",
  base64: "base64Slice",
  base64url: "base64urlSlice",
  ascii: "asciiSlice",
  latin1: "latin1Slice",
  hex: "hexSlice",
};

/** The binding `buffer` decodes; it is there when a decoder is, whose state is a `Buffer`. */
const textOf = (encoding, bytes) =>
  requireBuiltin("internal/bootstrap/realm").internalBinding("buffer")[SLICES[encoding]](bytes, 0, bytes.length);
const isContinuation = (byte) => (byte & 0xc0) === 0x80;

/** How many bytes the character has that `lead` starts; 0 where it starts none of several bytes. */
function utf8Length(lead) {
  if ((lead & 0xe0) === 0xc0) return 2;
  if ((lead & 0xf0) === 0xe0) return 3;
  return (lead & 0xf8) === 0xf0 ? 4 : 0;
}

/** `[buffered, missing]`: how many bytes at the end of `bytes` begin a character, and how many it lacks. */
function utf8Tail(bytes) {
  for (let buffered = 1; buffered <= Math.min(4, bytes.length); buffered++) {
    const byte = bytes[bytes.length - buffered];
    if (isContinuation(byte)) continue;
    const length = utf8Length(byte);
    return length > buffered ? [buffered, length - buffered] : [0, 0];
  }
  return [0, 0];
}

function utf16Tail(bytes) {
  if (bytes.length % 2 === 1) return [1, 1];
  return (bytes[bytes.length - 1] & 0xfc) === 0xd8 ? [2, 2] : [0, 0];
}

const base64Tail = ({ length }) => (length % 3 === 0 ? [0, 0] : [length % 3, 3 - (length % 3)]);

/** What an encoding whose characters take several bytes keeps for the next call; the others keep nothing. */
const TAILS = { utf8: utf8Tail, utf16le: utf16Tail, base64: base64Tail, base64url: base64Tail };

/** Completes the character that `state` holds the start of: `[text, rest of bytes]`. */
function complete(state, encoding, bytes) {
  let taken = Math.min(state[kMissingBytes], bytes.length);
  if (encoding === "utf8") {
    const end = bytes.subarray(0, taken).findIndex((byte) => !isContinuation(byte));
    // The character ends here, broken: its bytes are decoded as they are.
    if (end !== -1) state[kMissingBytes] = taken = end;
  }
  state.set(bytes.subarray(0, taken), state[kBufferedBytes]);
  state[kBufferedBytes] += taken;
  state[kMissingBytes] -= taken;
  const rest = bytes.subarray(taken);
  if (state[kMissingBytes] > 0) return ["", rest];
  const text = textOf(encoding, state.subarray(0, state[kBufferedBytes]));
  state[kBufferedBytes] = 0;
  return [text, rest];
}

/** The text of `view` after what earlier calls kept in `state`, a `Buffer` of `kSize` bytes. */
module.exports.decode = (state, view) => {
  const encoding = encodings[state[kEncodingField]];
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  const tailOf = TAILS[encoding];
  if (tailOf === undefined) return textOf(encoding, bytes);
  const [text, rest] = state[kMissingBytes] > 0 ? complete(state, encoding, bytes) : ["", bytes];
  if (rest.length === 0) return text;
  const [buffered, missing] = tailOf(rest);
  const end = rest.length - buffered;
  state.set(rest.subarray(end), 0);
  state[kBufferedBytes] = buffered;
  state[kMissingBytes] = missing;
  return text + textOf(encoding, rest.subarray(0, end));
};

/** The text of the unfinished character in `state`, which is empty then. */
module.exports.flush = (state) => {
  const encoding = encodings[state[kEncodingField]];
  // Half a UTF-16 unit has no text.
  const length = state[kBufferedBytes] - (encoding === "utf16le" ? state[kBufferedBytes] % 2 : 0);
  const text = textOf(encoding, state.subarray(0, length));
  state[kBufferedBytes] = state[kMissingBytes] = 0;
  return text;
};
