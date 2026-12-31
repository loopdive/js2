// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** SPKAC, a public key that its owner signed with a word of the asker (`src/crypto/crypto_spkac.cc`): `crypto.Certificate`. */
const { library } = requireBuiltin;
const { textOfLatin1 } = library.internalBinding("certificates/names");
const { dotted } = library.internalBinding("certificates/object-names");
const { bytesOf, failure } = library.internalBinding("crypto/bytes");
const { isSignedBy } = library.internalBinding("crypto/certificate-signatures");
const { readKey, writePublic } = library.internalBinding("crypto/key-documents");
const { kKeyEncodingSPKI, kKeyFormatDER, kKeyFormatPEM } = library.internalBinding("crypto/key-encodings");
const { fromBase64 } = library.internalBinding("crypto/key-texts");
const { DerReader } = library.internalBinding("cryptography/der");

const MAX_SIZE = 2 ** 31 - 1;
const BASE64 = /^\s*[A-Za-z0-9+/\s]*={0,2}\s*$/;

/** What `use` makes of the request in the text `given`, or `otherwise` where there is none. */
function withRequest(given, use, otherwise) {
  const bytes = bytesOf(given);
  if (bytes.length === 0) return "";
  if (bytes.length > MAX_SIZE) throw failure(new RangeError("spkac is too large"), "ERR_OUT_OF_RANGE");
  const text = textOfLatin1(bytes);
  try {
    if (!BASE64.test(text)) return otherwise;
    const reader = DerReader.outer(fromBase64(text));
    const signed = reader.whole();
    const algorithm = reader.whole();
    const algorithmIdentifier = dotted(DerReader.outer(algorithm).identifier());
    const contents = DerReader.outer(signed);
    const pair = readKey([contents.whole(), kKeyFormatDER, kKeyEncodingSPKI], false);
    return use({ signed, algorithm, algorithmIdentifier, signature: reader.bits(), pair, word: contents.contents() });
  } catch {
    return otherwise;
  }
}

const { Buffer } = requireBuiltin("buffer");
module.exports = {
  certVerifySpkac: (given) => withRequest(given, (request) => isSignedBy(request, request.pair), false),
  certExportPublicKey: (given) =>
    withRequest(given, ({ pair }) => Buffer.from(writePublic(pair, kKeyFormatPEM, kKeyEncodingSPKI)), ""),
  certExportChallenge: (given) => withRequest(given, ({ word }) => Buffer.from(word), ""),
};
