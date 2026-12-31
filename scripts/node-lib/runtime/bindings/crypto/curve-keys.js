// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Keys of elliptic curves with a name: their documents (SEC 1, RFC 5480, RFC 5915) and JSON Web Keys (`crypto_ec.cc`). */
const { library } = requireBuiltin;
const { failure } = library.internalBinding("crypto/bytes");
const { fromBase64, toBase64 } = library.internalBinding("crypto/key-texts");
const { DerReader, SEQUENCE, bits, bytesOfHex, identifier, integer, numberedPart, octets, sequence } =
  library.internalBinding("cryptography/der");
const { equalBytes } = library.internalBinding("cryptography/equal-bytes");
const { curveNamed, curveNames, curveNumbers } = library.internalBinding("cryptography/named-curves");
const { bytesOfNumber, numberOfBytes } = library.internalBinding("cryptography/number-bytes");

const [CURVE_KEY, PRIME_FIELD] = ["2a8648ce3d0201", "2a8648ce3d0101"];
const IDENTIFIERS = Object.entries({
  prime192v1: "2a8648ce3d030101",
  prime256v1: "2a8648ce3d030107",
  secp224r1: "2b81040021",
  secp256k1: "2b8104000a",
  secp384r1: "2b81040022",
  secp521r1: "2b81040023",
  brainpoolP256r1: "2b2403030208010107",
  brainpoolP384r1: "2b240303020801010b",
  brainpoolP512r1: "2b240303020801010d",
});
/** The names that NIST has for some, which JSON Web Keys take and Node as well. */
const NIST = { "P-256": "prime256v1", "P-384": "secp384r1", "P-521": "secp521r1", secp256k1: "secp256k1" };
const nameOf = (given) => (Object.hasOwn(NIST, given) ? NIST[given] : given);

const invalidCurve = () => failure(new TypeError("Invalid EC curve name"), "ERR_CRYPTO_INVALID_CURVE");

const [COMPRESSED, UNCOMPRESSED, HYBRID] = [2, 4, 6];

const number = (digits) => BigInt(`0x${digits}`);

/** The numbers of the curve themselves, where a document does not name it. */
function explicitNumbers(name) {
  const { prime, a, b, base, order } = curveNumbers(name);
  const { size } = curveNamed(name);
  const element = (digits) => octets(bytesOfNumber(number(digits), size));
  return sequence(
    integer(1),
    sequence(identifier(PRIME_FIELD), integer(number(prime))),
    sequence(element(a), element(b)),
    octets(bytesOfHex(base)),
    integer(number(order)),
    integer(1),
  );
}

/** Whether a document names the point that the curve `name` begins with. */
function beginsWith(name, bytes) {
  const curve = curveNamed(name);
  const point = curve.pointOf(bytes);
  return point !== undefined && equalBytes(curve.bytesOf(point, false), bytesOfHex(curveNumbers(name).base));
}

/** The curve with the numbers of a document that does not name it. */
function nameOfNumbers(reader) {
  const parts = reader.sequence();
  parts.integer();
  const field = parts.sequence();
  if (field.identifier() !== PRIME_FIELD) return undefined;
  const prime = field.integer();
  const coefficients = parts.sequence();
  const given = [prime, numberOfBytes(coefficients.octets()), numberOfBytes(coefficients.octets())];
  const base = parts.octets();
  given.push(parts.integer());
  if (parts.kind !== undefined && parts.integer() !== 1n) return undefined;
  return curveNames.find((name) => {
    const { prime, a, b, order } = curveNumbers(name);
    const isSame = [prime, a, b, order].every((digits, index) => number(digits) === given[index]);
    return isSame && beginsWith(name, base);
  });
}

/** The name behind a document's parameters, and whether they tell the numbers. */
function readCurve(reader) {
  const isExplicit = reader.kind === SEQUENCE;
  const digits = isExplicit ? undefined : reader.identifier();
  const name = isExplicit ? nameOfNumbers(reader) : IDENTIFIERS.find(([, known]) => known === digits)?.[0];
  if (name === undefined) throw new Error("unknown group");
  return { name, isExplicit };
}

function requirePoint(name, bytes) {
  const point = curveNamed(name)?.pointOf(bytes);
  if (point === undefined) throw new Error("invalid point");
  return point;
}

const invalidJwk = () => failure(new TypeError("Invalid JWK EC key"), "ERR_CRYPTO_INVALID_JWK");

class CurveKey {
  type = "ec";
  name;
  isExplicit;
  curve;
  /** A number, or undefined. */
  secret;
  #point;
  constructor(name, { point, secret, isExplicit = false }) {
    this.name = name;
    this.isExplicit = isExplicit;
    this.curve = curveNamed(name);
    this.secret = secret;
    if (secret !== undefined && !this.curve.isScalar(secret)) throw new Error("invalid private key");
    this.#point = point;
  }
  /** Computed where nobody told it. */
  get point() {
    return (this.#point ??= this.curve.publicOf(this.secret));
  }
  /** Whether both parts belong together. */
  isWhole() {
    if (!this.isPrivate) return true;
    return this.equals(new CurveKey(this.name, { secret: this.secret }));
  }

  static read(_, parameters, bytes, isPrivate) {
    const { name, isExplicit } = readCurve(parameters);
    return isPrivate ? CurveKey.#readPrivate(bytes, name, isExplicit) : CurveKey.ofPoint(name, bytes, isExplicit);
  }
  /** The older document, which says the curve itself. */
  static readPrivate(bytes) {
    return CurveKey.#readPrivate(bytes);
  }
  static #readPrivate(bytes, name, isExplicit) {
    const reader = DerReader.outer(bytes);
    if (reader.integer() !== 1n) throw new Error("wrong version");
    const secret = numberOfBytes(reader.octets());
    const curve = reader.has(0) ? readCurve(reader.numbered(0)) : { name, isExplicit };
    const point = reader.has(1) ? requirePoint(curve.name, reader.numbered(1).bits()) : undefined;
    reader.end();
    return new CurveKey(curve.name, { secret, point, isExplicit: curve.isExplicit });
  }
  static ofPoint(name, bytes, isExplicit) {
    return new CurveKey(name, { point: requirePoint(name, bytes), isExplicit });
  }
  /** The curve that a caller names. */
  static named(given) {
    const name = nameOf(given);
    const curve = curveNamed(name);
    if (curve === undefined) throw invalidCurve();
    return { name, curve };
  }
  static ofRaw(given, bytes, isPrivate) {
    const { name, curve } = CurveKey.named(given);
    if (!isPrivate) return CurveKey.ofPoint(name, bytes, false);
    if (bytes.length !== CurveKey.scalarSize(curve)) throw new Error("wrong length");
    return new CurveKey(name, { secret: numberOfBytes(bytes) });
  }
  static ofJwk({ crv, x, y, d }) {
    if (![crv, x, y].every((value) => typeof value === "string") || (d !== undefined && typeof d !== "string"))
      throw invalidJwk();
    if (!Object.hasOwn(NIST, crv)) throw invalidCurve();
    const name = NIST[crv];
    const curve = curveNamed(name);
    const point = curve.point(numberOfBytes(fromBase64(x)), numberOfBytes(fromBase64(y)));
    if (point === undefined) throw invalidJwk();
    const secret = d === undefined ? undefined : numberOfBytes(fromBase64(d));
    if (secret !== undefined && !curve.isScalar(secret)) throw invalidJwk();
    const pair = new CurveKey(name, { point, secret });
    if (!pair.isWhole()) throw invalidJwk();
    return pair;
  }
  static scalarSize({ order }) {
    return Math.ceil(order.toString(16).length / 2);
  }

  get isPrivate() {
    return this.secret !== undefined;
  }
  #parameters() {
    return this.isExplicit
      ? explicitNumbers(this.name)
      : identifier(IDENTIFIERS.find(([name]) => name === this.name)[1]);
  }
  algorithm() {
    return sequence(identifier(CURVE_KEY), this.#parameters());
  }
  publicBytes() {
    return this.curve.bytesOf(this.point, false);
  }
  #document(...parameters) {
    return sequence(integer(1), octets(this.rawPrivate()), ...parameters, numberedPart(1, bits(this.publicBytes())));
  }
  privateBytes() {
    return this.#document();
  }
  oldPrivate() {
    return { label: "EC PRIVATE KEY", bytes: this.#document(numberedPart(0, this.#parameters())) };
  }
  rawPublic(form = UNCOMPRESSED) {
    const bytes = this.curve.bytesOf(this.point, form === COMPRESSED);
    if (form === HYBRID) bytes[0] = HYBRID | (bytes[bytes.length - 1] & 1);
    return bytes;
  }
  rawPrivate() {
    return bytesOfNumber(this.secret, CurveKey.scalarSize(this.curve));
  }

  details() {
    return { namedCurve: this.name };
  }
  jwk(isPrivate) {
    const crv = Object.keys(NIST).find((name) => NIST[name] === this.name);
    if (crv === undefined)
      throw failure(new Error(`Unsupported JWK EC curve: ${this.name}.`), "ERR_CRYPTO_JWK_UNSUPPORTED_CURVE");
    const bytes = this.publicBytes();
    const end = 1 + this.curve.size;
    const own = { kty: "EC", x: toBase64(bytes.slice(1, end)), y: toBase64(bytes.slice(end)), crv };
    return isPrivate ? { ...own, d: toBase64(this.rawPrivate()) } : own;
  }
  equals(other) {
    return other.name === this.name && equalBytes(other.publicBytes(), this.publicBytes());
  }
}

module.exports = { CurveKey, CURVE_IDENTIFIERS: [CURVE_KEY] };
