// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** The bytes of a JSON Web Key, and of keys as text. */
const base64Of = (bytes, encoding) =>
  requireBuiltin("buffer").Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString(encoding);

const fromBase64 = (text) => new Uint8Array(requireBuiltin("buffer").Buffer.from(text, "base64"));
const toBase64 = (bytes) => base64Of(bytes, "base64url");

module.exports = { base64Of, fromBase64, toBase64 };
