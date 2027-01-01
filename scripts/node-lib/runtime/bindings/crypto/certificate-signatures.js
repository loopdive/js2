// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Whether a key signed a certificate, by the algorithm that the certificate names (RFC 5280, RFC 4055, RFC 8410). */
const { library } = requireBuiltin;
const { signatureName } = library.internalBinding("certificates/object-names");
const { digestNamed } = library.internalBinding("crypto/digests");
const { PADDING, readRestrictions } = library.internalBinding("crypto/rsa-keys");
const { isSignature } = library.internalBinding("crypto/signatures");
const { DerReader } = library.internalBinding("cryptography/der");

/** What the filling of a signature with RSA-PSS is, from the parameters of its algorithm. */
function pssOptions(algorithm) {
  const reader = DerReader.outer(algorithm);
  reader.identifier();
  const { hashAlgorithm, mgf1HashAlgorithm, saltLength } = readRestrictions(reader);
  if (hashAlgorithm !== mgf1HashAlgorithm) throw new Error("two hashes");
  return { digest: hashAlgorithm, padding: PADDING.pss, saltLength };
}

/** The kinds of keys that sign so, the hash, and how it is filled; undefined for an algorithm that js2 lacks. */
function schemeOf({ algorithm, algorithmIdentifier }) {
  const name = signatureName(algorithmIdentifier);
  if (name === "ED25519" || name === "ED448") return { types: [name.toLowerCase()] };
  if (name === "rsassaPss") return { types: ["rsa", "rsa-pss"], ...pssOptions(algorithm) };
  const digest = /sha\d+|md5/i.exec(name)?.[0].toLowerCase();
  if (name?.startsWith("ecdsa")) return { types: ["ec"], digest };
  return name?.endsWith("RSAEncryption") ? { types: ["rsa"], digest, padding: PADDING.pkcs1 } : undefined;
}

/** Whether a key of its kind can have signed the certificate. */
const fitsAlgorithm = (certificate, pair) => schemeOf(certificate)?.types.includes(pair.type) === true;

function isSignedBy(certificate, pair) {
  const { types = [], digest, ...options } = schemeOf(certificate) ?? {};
  if (!types.includes(pair.type)) return false;
  return isSignature(pair, digest && digestNamed(digest), options, certificate.signed, certificate.signature);
}

module.exports = { fitsAlgorithm, isSignedBy, schemeOf };
