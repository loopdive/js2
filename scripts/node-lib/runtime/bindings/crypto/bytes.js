// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** What a caller gives as bytes, and the bytes as a caller wants them. */
const known = (encoding) => requireBuiltin("internal/util").normalizeEncoding(encoding);

/** `value` is a view, a buffer, a key, or a text in the encoding `encoding`. */
function bytesOf(value, encoding) {
  if (typeof value === "string") return requireBuiltin("buffer").Buffer.from(value, known(encoding) ?? "utf8");
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return value.secret ?? new Uint8Array(value);
}

/** `bytes`, a `Uint8Array` with a buffer of its own: as a `Buffer`, or as a text where `encoding` names one. */
function encoded(bytes, encoding) {
  const buffer = requireBuiltin("buffer").Buffer.from(bytes.buffer);
  const wanted = encoding === undefined || encoding === "buffer" ? undefined : known(encoding);
  return wanted === undefined ? buffer : buffer.toString(wanted);
}

function equalBytes(first, second) {
  let difference = first.length ^ second.length;
  for (let index = 0; index < first.length; index++) difference |= first[index] ^ second[index];
  return difference === 0;
}

const failure = (error, code) => Object.assign(error, { code });

module.exports = { bytesOf, encoded, equalBytes, failure };
