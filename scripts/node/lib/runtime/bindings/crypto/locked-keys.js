// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Private keys that a passphrase locks: as in PKCS#8 (RFC 8018, PBES2), and the older texts of OpenSSL. */
const { library } = requireBuiltin;
const { opensslFailure } = library.internalBinding("crypto/bytes");
const { knownCipher } = library.internalBinding("crypto/cipher-list");
const { CipherBase } = library.internalBinding("crypto/ciphers");
const { nameOfIdentifier } = library.internalBinding("crypto/digest-identifiers");
const { digestNamed } = library.internalBinding("crypto/digests");
const { DerReader, INTEGER, bytesOfHex, hexOf, identifier, integer, nothing, octets, sequence } =
  library.internalBinding("cryptography/der");
const { hashOf } = library.internalBinding("cryptography/hmac");
const { pbkdf2 } = library.internalBinding("cryptography/pbkdf2");
const { fillRandomly } = library.internalBinding("cryptography/random");

const [LOCKED, DERIVED] = ["2a864886f70d01050d", "2a864886f70d01050c"];
/** The codes that PBKDF2 is made of, by the hash. */
const CODES = { sha1: "07", sha224: "08", sha256: "09", sha384: "0a", sha512: "0b" };
const codeIdentifier = (name) => `2a864886f70d02${CODES[name]}`;
const CIPHERS = {
  "des-ede3-cbc": "2a864886f70d0307",
  ...Object.fromEntries(
    Object.entries({ 128: 0x01, 192: 0x15, 256: 0x29 }).flatMap(([bits, first]) =>
      ["ecb", "cbc", "ofb", "cfb"].map((mode, index) => [
        `aes-${bits}-${mode}`,
        `6086480165030401${(first + index).toString(16).padStart(2, "0")}`,
      ]),
    ),
  ),
};
/** Those that name a tag or nothing beside the start. */
const NOT_ALONE = /-(gcm|ccm|ocb|wrap|wrap-pad)$/;
const ROUNDS = 2048;

/** `name` turns `bytes` one way or the other. */
function turned(encrypts, name, key, start, bytes) {
  const cipher = new CipherBase(encrypts, name, key, start.length === 0 ? null : start, -1);
  return new Uint8Array(requireBuiltin("buffer").Buffer.concat([cipher.update(bytes), cipher.final()]));
}

function lock(bytes, cipherName, passphrase) {
  const { name, keyLength, ivLength } = knownCipher(cipherName);
  if (NOT_ALONE.test(name))
    throw opensslFailure("0300007A", "digital envelope routines", "cipher parameter error", "EVP_");
  if (!Object.hasOwn(CIPHERS, name))
    throw opensslFailure("0680006C", "asn1 encoding routines", "cipher has no object identifier", "ASN1_");
  const [salt, start] = [fillRandomly(new Uint8Array(16)), fillRandomly(new Uint8Array(ivLength))];
  const key = pbkdf2(digestNamed("sha256").make, passphrase, salt, ROUNDS, keyLength);
  const code = sequence(identifier(codeIdentifier("sha256")), nothing());
  const derivation = sequence(identifier(DERIVED), sequence(octets(salt), integer(ROUNDS), code));
  const cipher = sequence(identifier(CIPHERS[name]), octets(start));
  return sequence(
    sequence(identifier(LOCKED), sequence(derivation, cipher)),
    octets(turned(true, name, key, start, bytes)),
  );
}

function unlock(bytes, passphrase) {
  const reader = DerReader.outer(bytes);
  const algorithm = reader.sequence();
  if (algorithm.identifier() !== LOCKED) throw new Error("unsupported algorithm");
  const parameters = algorithm.sequence();
  const [derivation, cipher] = [parameters.sequence(), parameters.sequence()];
  if (derivation.identifier() !== DERIVED) throw new Error("unsupported derivation");
  const how = derivation.sequence();
  const [salt, rounds] = [how.octets(), Number(how.integer())];
  if (how.kind === INTEGER) how.integer();
  const code = how.kind === undefined ? codeIdentifier("sha1") : how.sequence().identifier();
  const hash = Object.keys(CODES).find((name) => codeIdentifier(name) === code);
  const digits = cipher.identifier();
  const name = Object.keys(CIPHERS).find((known) => CIPHERS[known] === digits);
  if (hash === undefined || name === undefined) throw new Error("unsupported cipher");
  const key = pbkdf2(digestNamed(hash).make, passphrase, salt, rounds, knownCipher(name).keyLength);
  return turned(false, name, key, cipher.octets(), reader.octets());
}

/** The key that the older texts have: MD5, again and again. */
function oldKey(passphrase, start, length) {
  const { Buffer } = requireBuiltin("buffer");
  const key = new Uint8Array(length);
  let last = new Uint8Array(0);
  for (let at = 0; at < length; at += last.length) {
    last = hashOf(digestNamed("md5").make, new Uint8Array(Buffer.concat([last, passphrase, start.subarray(0, 8)])));
    key.set(last.subarray(0, length - at), at);
  }
  return key;
}

/** Answers the bytes and the lines that a text has before them. */
function lockOld(bytes, cipherName, passphrase) {
  const { name, keyLength, ivLength } = knownCipher(cipherName);
  if (ivLength === 0) throw opensslFailure("04800071", "PEM routines", "unsupported cipher", "PEM_");
  const start = fillRandomly(new Uint8Array(ivLength));
  const headers = ["Proc-Type: 4,ENCRYPTED", `DEK-Info: ${name.toUpperCase()},${hexOf(start).toUpperCase()}`];
  return { bytes: turned(true, name, oldKey(passphrase, start, keyLength), start, bytes), headers };
}

function unlockOld(bytes, information, passphrase) {
  const [name, digits] = information.split(",");
  const start = bytesOfHex(digits);
  return turned(false, name, oldKey(passphrase, start, knownCipher(name).keyLength), start, bytes);
}

module.exports = { lock, lockOld, unlock, unlockOld };
