// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Keys of RSA: their documents (RFC 8017), JSON Web Keys and details (`src/crypto/crypto_rsa.cc`). */
const { library } = requireBuiltin;
const { failure } = library.internalBinding("crypto/bytes");
const { digestIdentifier, nameOfIdentifier } = library.internalBinding("crypto/digest-identifiers");
const { digestNamed } = library.internalBinding("crypto/digests");
const { fromBase64, toBase64 } = library.internalBinding("crypto/key-texts");
const { DerReader, bits, identifier, integer, nothing, numberedPart, sequence } =
  library.internalBinding("cryptography/der");
const { bitsOf, bytesOfNumber, numberOfBytes } = library.internalBinding("cryptography/number-bytes");

const [RSA, RSA_PSS, MASK] = ["2a864886f70d010101", "2a864886f70d01010a", "2a864886f70d010108"];
/** The members of a private key, in the order of its document. */
const PRIVATE = ["d", "p", "q", "dp", "dq", "qi"];

/** The ways to fill a message, by OpenSSL's numbers. */
const PADDING = { pkcs1: 1, none: 3, oaep: 4, x931: 5, pss: 6 };

/** The hash function that a document names. */
function readDigest(reader) {
  const name = nameOfIdentifier(reader.sequence().identifier());
  if (name === undefined) throw new Error("unknown hash");
  return name;
}

/** What a key of the type `rsa-pss` may be used with; undefined where it says nothing. */
function readRestrictions(reader) {
  if (reader.kind === undefined) return undefined;
  const parts = reader.sequence();
  const hashAlgorithm = parts.has(0) ? readDigest(parts.numbered(0)) : "sha1";
  let mgf1HashAlgorithm = "sha1";
  if (parts.has(1)) {
    const mask = parts.numbered(1).sequence();
    if (mask.identifier() !== MASK) throw new Error("unknown mask");
    mgf1HashAlgorithm = readDigest(mask);
  }
  const saltLength = parts.has(2) ? Number(parts.numbered(2).integer()) : 20;
  if (parts.has(3) && parts.numbered(3).integer() !== 1n) throw new Error("unknown end");
  parts.end();
  return { hashAlgorithm, mgf1HashAlgorithm, saltLength };
}

function writeRestrictions({ hashAlgorithm, mgf1HashAlgorithm, saltLength }, ending) {
  const [hash, mask] = [hashAlgorithm, mgf1HashAlgorithm].map((name) => digestIdentifier(digestNamed(name), ending));
  return sequence(
    ...(hashAlgorithm === "sha1" ? [] : [numberedPart(0, hash)]),
    ...(mgf1HashAlgorithm === "sha1" ? [] : [numberedPart(1, sequence(identifier(MASK), mask))]),
    ...(saltLength === 20 ? [] : [numberedPart(2, integer(saltLength))]),
  );
}

const invalidJwk = () => failure(new TypeError("Invalid JWK RSA key"), "ERR_CRYPTO_INVALID_JWK");

class RsaKey {
  type;
  /** `n` and `e`, and of a private key those of `PRIVATE`. */
  numbers;
  restrictions;
  constructor(numbers, type = "rsa", restrictions = undefined) {
    this.numbers = numbers;
    this.type = type;
    this.restrictions = restrictions;
  }

  /** Of a document whose algorithm is `digits`, with the reader of its parameters. */
  static read(digits, parameters, bytes, isPrivate) {
    const numbers = isPrivate ? RsaKey.readPrivate(bytes) : RsaKey.readPublic(bytes);
    if (digits === RSA_PSS) return new RsaKey(numbers, "rsa-pss", readRestrictions(parameters));
    // The parameters say nothing, or are missing.
    if (parameters.kind !== undefined) parameters.whole();
    return new RsaKey(numbers);
  }
  static readPublic(bytes) {
    return DerReader.outer(bytes).exactly((reader) => ({ n: reader.integer(), e: reader.integer() }));
  }
  static readPrivate(bytes) {
    const reader = DerReader.outer(bytes);
    if (reader.integer() !== 0n) throw new Error("more than two primes");
    const names = ["n", "e", ...PRIVATE];
    return Object.fromEntries(names.map((name) => [name, reader.integer()]));
  }
  static ofJwk(jwk) {
    const isPrivate = jwk.d !== undefined;
    const names = ["n", "e", ...(isPrivate ? PRIVATE : [])];
    if (names.some((name) => typeof jwk[name] !== "string") || jwk.oth !== undefined) throw invalidJwk();
    const numbers = Object.fromEntries(names.map((name) => [name, numberOfBytes(fromBase64(jwk[name]))]));
    if (isPrivate && numbers.p * numbers.q !== numbers.n) throw invalidJwk();
    return new RsaKey(numbers);
  }

  get isPrivate() {
    return this.numbers.d !== undefined;
  }
  #algorithm(digits, ending) {
    if (this.type === "rsa") return sequence(identifier(digits), nothing());
    return sequence(identifier(digits), ...(this.restrictions ? [writeRestrictions(this.restrictions, ending)] : []));
  }
  algorithm() {
    return this.#algorithm(this.type === "rsa" ? RSA : RSA_PSS);
  }
  /** The public document as TLS tells it: every key calls itself one of RSA, whatever it is restricted to. */
  plainDocument() {
    return sequence(this.#algorithm(RSA, []), bits(this.publicBytes()));
  }
  publicBytes() {
    const { n, e } = this.numbers;
    return sequence(integer(n), integer(e));
  }
  privateBytes() {
    const { n, e } = this.numbers;
    return sequence(integer(0), ...[n, e, ...PRIVATE.map((name) => this.numbers[name])].map(integer));
  }
  /** The older documents, for this kind of key alone. */
  oldPublic() {
    return { label: "RSA PUBLIC KEY", bytes: this.publicBytes() };
  }
  oldPrivate() {
    return { label: "RSA PRIVATE KEY", bytes: this.privateBytes() };
  }

  details() {
    const { n, e } = this.numbers;
    const own = { modulusLength: bitsOf(n), publicExponent: bytesOfNumber(e).buffer };
    return { ...own, ...this.restrictions };
  }
  jwk(isPrivate, takesPss) {
    if (this.type !== "rsa" && !takesPss) return undefined;
    const names = ["n", "e", ...(isPrivate ? PRIVATE : [])];
    const members = names.map((name) => [name, toBase64(bytesOfNumber(this.numbers[name]))]);
    return { kty: "RSA", ...Object.fromEntries(members) };
  }
  equals({ type, numbers }) {
    return type === this.type && numbers.n === this.numbers.n && numbers.e === this.numbers.e;
  }
}

module.exports = { PADDING, RsaKey, RSA_IDENTIFIERS: [RSA, RSA_PSS], readRestrictions };
