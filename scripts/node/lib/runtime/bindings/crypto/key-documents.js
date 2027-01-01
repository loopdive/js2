// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Public and private keys as callers give and want them: documents, texts, JSON Web Keys, raw bytes (`crypto_keys.cc`). */
const { library } = requireBuiltin;
const { bytesOf, failure, lacking, opensslFailure } = library.internalBinding("crypto/bytes");
const { CURVE_IDENTIFIERS, CurveKey } = library.internalBinding("crypto/curve-keys");
const { base64Of, fromBase64 } = library.internalBinding("crypto/key-texts");
const { lock, lockOld, unlock, unlockOld } = library.internalBinding("crypto/locked-keys");
const { RAW_IDENTIFIERS, RAW_TYPES, RawKey } = library.internalBinding("crypto/raw-keys");
const { RSA_IDENTIFIERS, RsaKey } = library.internalBinding("crypto/rsa-keys");
const { DerReader, SEQUENCE, bits, integer, octets, sequence } = library.internalBinding("cryptography/der");
const { readPem, writePem } = library.internalBinding("cryptography/pem");
const encodings = library.internalBinding("crypto/key-encodings");
const { kKeyFormatPEM, kKeyFormatJWK, kKeyFormatRawPublic, kKeyFormatRawPrivate } = encodings;
const { kKeyFormatRawSeed, kKeyEncodingPKCS1, kKeyEncodingPKCS8, kKeyEncodingSPKI, kKeyEncodingSEC1 } = encodings;

/** By the identifier of its algorithm. */
const FAMILIES = new Map([
  ...RSA_IDENTIFIERS.map((digits) => [digits, RsaKey]),
  ...CURVE_IDENTIFIERS.map((digits) => [digits, CurveKey]),
  ...RAW_IDENTIFIERS.map((digits) => [digits, RawKey]),
]);
/** What js2 does not have, and says so, by how their identifiers begin. */
const LACKING = Object.entries({
  "2a8648ce380401": "DSA keys",
  "2a864886f70d010301": "Diffie-Hellman keys",
  6086480165030403: "ML-DSA and SLH-DSA keys",
  6086480165030404: "ML-KEM keys",
});

const incompatible = () =>
  failure(
    new Error("The selected key encoding is incompatible with the key type"),
    "ERR_CRYPTO_INCOMPATIBLE_KEY_OPTIONS",
  );
const invalid = (text, code) => failure(new TypeError(text), code);

/** `contentsOf` answers the bytes of the key once its algorithm is read. */
function readKnown(reader, contentsOf, isPrivate) {
  const algorithm = reader.sequence();
  const digits = algorithm.identifier();
  const family = FAMILIES.get(digits);
  if (family === undefined) {
    const known = LACKING.find(([start]) => digits.startsWith(start));
    if (known !== undefined) lacking(known[1]);
    throw new Error("unknown algorithm");
  }
  const pair = family.read(digits, algorithm, contentsOf(), isPrivate);
  algorithm.end();
  return pair;
}
function readSpki(bytes) {
  const reader = DerReader.outer(bytes);
  const pair = readKnown(reader, () => reader.bits(), false);
  reader.end();
  return pair;
}
function readPkcs8(bytes) {
  const reader = DerReader.outer(bytes);
  reader.integer();
  return readKnown(reader, () => reader.octets(), true);
}
/** The key in a certificate (RFC 5280). */
function readCertificate(bytes) {
  const contents = DerReader.outer(bytes).sequence();
  if (contents.has(0)) contents.whole();
  // Its number, the algorithm, who issued it, for how long and for whom.
  for (let part = 0; part < 5; part++) contents.whole();
  return readSpki(contents.whole());
}

const passphraseNeeded = () => invalid("Passphrase required for encrypted key", "ERR_MISSING_PASSPHRASE");
/** What OpenSSL says where it would ask a person. */
const notAnswered = () =>
  opensslFailure("07880109", "common libcrypto routines", "interrupted or cancelled", "CRYPTO_");
function requirePassphrase(passphrase, refusal) {
  if (passphrase === undefined || passphrase === null) throw refusal();
  return new Uint8Array(bytesOf(passphrase));
}

/** By the label of a text. */
const PUBLIC_TEXTS = {
  "PUBLIC KEY": readSpki,
  "RSA PUBLIC KEY": (bytes) => new RsaKey(RsaKey.readPublic(bytes)),
  CERTIFICATE: readCertificate,
};
const PRIVATE_TEXTS = {
  "PRIVATE KEY": readPkcs8,
  "ENCRYPTED PRIVATE KEY": (bytes, passphrase) => readPkcs8(unlock(bytes, requirePassphrase(passphrase, notAnswered))),
  "RSA PRIVATE KEY": (bytes) => new RsaKey(RsaKey.readPrivate(bytes)),
  "EC PRIVATE KEY": (bytes) => CurveKey.readPrivate(bytes),
  "DSA PRIVATE KEY": () => lacking("DSA keys"),
};

function readText(data, passphrase, isPrivateWanted) {
  const text = requireBuiltin("buffer").Buffer.from(data.buffer, data.byteOffset, data.length).toString("latin1");
  const find = (readers) => {
    const found = readPem(text, (label) => Object.hasOwn(readers, label));
    return found && { ...found, read: readers[found.label] };
  };
  const found = (isPrivateWanted ? undefined : find(PUBLIC_TEXTS)) ?? find(PRIVATE_TEXTS);
  if (found === undefined) throw new Error("no key");
  const bytes = fromBase64(found.base64);
  const information = found.headers.get("DEK-Info");
  if (information === undefined) return found.read(bytes, passphrase);
  return found.read(unlockOld(bytes, information, requirePassphrase(passphrase, notAnswered)));
}

/** A document without a label; `type` says what is in it. */
function readBytes(bytes, type, passphrase, isPrivateWanted) {
  if (type === kKeyEncodingSPKI) return readSpki(bytes);
  if (type === kKeyEncodingSEC1) return CurveKey.readPrivate(bytes);
  if (type === kKeyEncodingPKCS1) {
    // A private key begins with its version, 0; a public one with the modulus.
    const isPrivate = isPrivateWanted || DerReader.outer(bytes).integer() === 0n;
    return new RsaKey(isPrivate ? RsaKey.readPrivate(bytes) : RsaKey.readPublic(bytes));
  }
  const isLocked = DerReader.outer(bytes).kind === SEQUENCE;
  return readPkcs8(isLocked ? unlock(bytes, requirePassphrase(passphrase, passphraseNeeded)) : bytes);
}

function isDocument(bytes) {
  try {
    return DerReader.outer(bytes) !== undefined;
  } catch {
    return false;
  }
}
/** The error for bytes that are no key. */
function unreadable(bytes, format, type, isPrivateWanted) {
  if (format !== kKeyFormatPEM) {
    if (!isPrivateWanted && (type === kKeyEncodingSPKI || type === kKeyEncodingPKCS1))
      return new Error("Failed to read asymmetric key");
    if (!isDocument(bytes)) return opensslFailure("0680008E", "asn1 encoding routines", "not enough data", "ASN1_");
  }
  return opensslFailure("1E08010C", "DECODER routines", "unsupported");
}

const JWK_FAMILIES = { RSA: RsaKey, EC: CurveKey, OKP: RawKey };
function readJwk(jwk, isPrivateWanted) {
  const { kty } = jwk;
  if (typeof kty !== "string") throw invalid("Invalid JWK format", "ERR_CRYPTO_INVALID_JWK");
  if (!Object.hasOwn(JWK_FAMILIES, kty))
    throw invalid(`${kty} is not a supported JWK key type`, "ERR_CRYPTO_INVALID_JWK");
  const pair = JWK_FAMILIES[kty].ofJwk(jwk);
  if (isPrivateWanted && !pair.isPrivate)
    throw invalid("JWK does not contain private key material", "ERR_CRYPTO_INVALID_JWK");
  return pair;
}

/** Types that have no form of bytes alone. */
const WITHOUT_RAW = ["rsa", "rsa-pss", "dsa", "dh"];
function readRaw(bytes, format, type, curve) {
  const isRaw = RAW_TYPES.includes(type);
  if (WITHOUT_RAW.includes(type) || ((isRaw || type === "ec") && format === kKeyFormatRawSeed)) throw incompatible();
  if (!isRaw && type !== "ec") throw invalid(`Invalid asymmetricKeyType: ${type}`, "ERR_INVALID_ARG_VALUE");
  const isPrivate = format === kKeyFormatRawPrivate;
  try {
    return isRaw ? RawKey.ofRaw(type, bytes, isPrivate) : CurveKey.ofRaw(curve, bytes, isPrivate);
  } catch (error) {
    throw error.code ? error : invalid("Invalid key data", "ERR_INVALID_ARG_VALUE");
  }
}

/** The key behind the five arguments that each function of Node's C++ takes for one. */
function readKey([data, format, type, passphrase, curve], isPrivateWanted) {
  if (data.pair !== undefined) return data.pair;
  if (format === kKeyFormatJWK) return readJwk(data, isPrivateWanted);
  if (format === encodings.kKeyFormatStore) lacking("keys behind a URL");
  const bytes = new Uint8Array(bytesOf(data));
  if (format >= kKeyFormatRawPublic) return readRaw(bytes, format, type, curve);
  try {
    if (format === kKeyFormatPEM) return readText(bytes, passphrase, isPrivateWanted);
    return readBytes(bytes, type, passphrase, isPrivateWanted);
  } catch (error) {
    // A reader says only that it got no further.
    throw error.code ? error : unreadable(bytes, format, type, isPrivateWanted);
  }
}

function written(format, label, bytes, headers) {
  if (format === kKeyFormatPEM) return writePem(label, base64Of(bytes, "base64"), headers);
  return requireBuiltin("buffer").Buffer.from(bytes.buffer);
}

function writeJwk(pair, isPrivate, takesPss = false) {
  const jwk = pair.jwk(isPrivate, takesPss);
  if (jwk === undefined) throw failure(new Error("Unsupported JWK Key Type."), "ERR_CRYPTO_JWK_UNSUPPORTED_KEY_TYPE");
  return jwk;
}

/** The key as bytes alone. */
function writeRaw(pair, isPrivate, form) {
  if (pair.rawPublic === undefined) throw incompatible();
  return requireBuiltin("buffer").Buffer.from((isPrivate ? pair.rawPrivate() : pair.rawPublic(form)).buffer);
}

function writePublic(pair, format, type) {
  if (format === kKeyFormatJWK) return writeJwk(pair, false);
  if (format === kKeyFormatRawPublic) return writeRaw(pair, false, type);
  if (type === kKeyEncodingPKCS1) {
    const { label, bytes } = pair.oldPublic();
    return written(format, label, bytes);
  }
  return written(format, "PUBLIC KEY", sequence(pair.algorithm(), bits(pair.publicBytes())));
}

function writePrivate(pair, format, type, cipher, passphrase) {
  if (format === kKeyFormatJWK) return writeJwk(pair, true);
  if (format === kKeyFormatRawPrivate) return writeRaw(pair, true);
  if (format === kKeyFormatRawSeed) throw incompatible();
  const isLocked = typeof cipher === "string";
  const secret = isLocked ? new Uint8Array(bytesOf(passphrase)) : undefined;
  if (type !== kKeyEncodingPKCS8) {
    const { label, bytes } = pair.oldPrivate();
    if (!isLocked) return written(format, label, bytes);
    const locked = lockOld(bytes, cipher, secret);
    return written(format, label, locked.bytes, locked.headers);
  }
  const bytes = sequence(integer(0), pair.algorithm(), octets(pair.privateBytes()));
  if (!isLocked) return written(format, "PRIVATE KEY", bytes);
  return written(format, "ENCRYPTED PRIVATE KEY", lock(bytes, cipher, secret));
}

module.exports = { incompatible, readKey, writeJwk, writePrivate, writePublic, writeRaw };
