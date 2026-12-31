// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Keys that are bytes alone: Ed25519, Ed448, X25519 and X448 (RFC 8410). */
const { library } = requireBuiltin;
const { failure } = library.internalBinding("crypto/bytes");
const { fromBase64, toBase64 } = library.internalBinding("crypto/key-texts");
const { DerReader, identifier, octets, sequence } = library.internalBinding("cryptography/der");
const { ed25519, ed448 } = library.internalBinding("cryptography/edwards");
const { equalBytes } = library.internalBinding("cryptography/equal-bytes");
const { x25519, x448 } = library.internalBinding("cryptography/key-exchange");
const { fillRandomly } = library.internalBinding("cryptography/random");

/** By the type: the name in a JSON Web Key, the identifier, and what makes the curve, once. */
const KINDS = {
  x25519: { crv: "X25519", digits: "2b656e", make: x25519 },
  x448: { crv: "X448", digits: "2b656f", make: x448 },
  ed25519: { crv: "Ed25519", digits: "2b6570", make: ed25519 },
  ed448: { crv: "Ed448", digits: "2b6571", make: ed448 },
};
const curves = new Map();
function curveOf(type) {
  if (!curves.has(type)) curves.set(type, KINDS[type].make());
  return curves.get(type);
}

const invalidJwk = () => failure(new TypeError("Invalid JWK OKP key"), "ERR_CRYPTO_INVALID_JWK");

class RawKey {
  type;
  curve;
  /** Bytes, or undefined. */
  secret;
  #key;
  constructor(type, { key, secret }) {
    this.type = type;
    this.curve = curveOf(type);
    if ((secret ?? key).length !== this.curve.size) throw new Error("wrong length");
    this.secret = secret && new Uint8Array(secret);
    this.#key = key && new Uint8Array(key);
  }
  /** Computed where nobody told it. */
  get key() {
    return (this.#key ??= this.curve.publicOf(this.secret));
  }

  static read(digits, _, bytes, isPrivate) {
    const type = Object.keys(KINDS).find((name) => KINDS[name].digits === digits);
    return RawKey.ofRaw(type, isPrivate ? new DerReader(bytes).octets() : bytes, isPrivate);
  }
  static generate(type) {
    return new RawKey(type, { secret: fillRandomly(new Uint8Array(curveOf(type).size)) });
  }
  static ofRaw(type, bytes, isPrivate) {
    return new RawKey(type, isPrivate ? { secret: bytes } : { key: bytes });
  }
  static ofJwk({ crv, x, d }) {
    const type = Object.keys(KINDS).find((name) => KINDS[name].crv === crv);
    if (type === undefined || typeof x !== "string" || (d !== undefined && typeof d !== "string")) throw invalidJwk();
    const [key, secret] = [fromBase64(x), d === undefined ? undefined : fromBase64(d)];
    const { size } = curveOf(type);
    if (key.length !== size || (secret !== undefined && secret.length !== size)) throw invalidJwk();
    const made = new RawKey(type, { secret, key: secret ? undefined : key });
    if (!equalBytes(made.key, key)) throw invalidJwk();
    return made;
  }

  get isPrivate() {
    return this.secret !== undefined;
  }
  algorithm() {
    return sequence(identifier(KINDS[this.type].digits));
  }
  publicBytes() {
    return this.key;
  }
  privateBytes() {
    return octets(this.secret);
  }
  rawPublic() {
    return this.key.slice();
  }
  rawPrivate() {
    return this.secret.slice();
  }
  jwk(isPrivate) {
    const own = { kty: "OKP", crv: KINDS[this.type].crv, x: toBase64(this.key) };
    return isPrivate ? { ...own, d: toBase64(this.secret) } : own;
  }
  equals({ type, key }) {
    return type === this.type && equalBytes(key, this.key);
  }
}

module.exports = {
  RawKey,
  RAW_IDENTIFIERS: Object.values(KINDS).map(({ digits }) => digits),
  RAW_TYPES: Object.keys(KINDS),
};
