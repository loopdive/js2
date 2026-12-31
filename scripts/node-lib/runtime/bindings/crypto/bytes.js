// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** What the parts of `crypto` share: the bytes a caller gives, the bytes as a caller wants them, and refusals. */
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

const failure = (error, code) => Object.assign(error, { code });

/** An error as OpenSSL's: `number` is its own in hexadecimal digits, `prefix` what Node's code has for its library. */
const opensslFailure = (number, library, reason, prefix = "") =>
  numbered(number, library, reason, `ERR_OSSL_${prefix}`);
/** The same of its part for TLS, whose number for `reason` is `number`. */
const tlsFailure = (number, reason) =>
  numbered((0x0a000000 + number).toString(16).toUpperCase().padStart(8, "0"), "SSL routines", reason, "ERR_SSL_");
function numbered(number, library, reason, prefix) {
  const error = new Error(`error:${number}:${library}::${reason}`);
  return failure(Object.assign(error, { library, reason }), prefix + reason.toUpperCase().replaceAll(" ", "_"));
}

/** OpenSSL's refusal of a key that cannot do what is asked. */
const notForKeys = () =>
  opensslFailure("03000096", "digital envelope routines", "operation not supported for this keytype", "EVP_");

/** Throws that js2 lacks `name`. */
function lacking(name) {
  const holder = {};
  absent(holder, [name]);
  holder[name]();
}

module.exports = { bytesOf, encoded, failure, lacking, notForKeys, opensslFailure, tlsFailure };
