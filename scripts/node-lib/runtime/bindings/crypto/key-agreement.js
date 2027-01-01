// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** One secret from two pairs of keys (`src/crypto/crypto_ec.cc`, `DHBitsJob` of `crypto_dh.cc`). */
const { library } = requireBuiltin;
const { bytesOf, failure, notForKeys, opensslFailure } = library.internalBinding("crypto/bytes");
const { CurveKey } = library.internalBinding("crypto/curve-keys");
const { Job } = library.internalBinding("crypto/jobs");
const { readKey } = library.internalBinding("crypto/key-documents");
const { times } = library.internalBinding("cryptography/group");
const { bytesOfNumber, numberOfBytes } = library.internalBinding("cryptography/number-bytes");
const { drawBelow } = library.internalBinding("cryptography/random-number");

const refusal = (text, code = "ERR_CRYPTO_OPERATION_FAILED") => failure(new Error(text), code);
const buffered = (bytes) => requireBuiltin("buffer").Buffer.from(bytes.buffer);

/** The first coordinate of the point that both sides come to. */
const sharedPoint = (curve, secret, point) =>
  bytesOfNumber(curve.coordinates(times(curve, point, secret))[0], curve.size);

const failedDerivation = () => opensslFailure("1C8000A4", "Provider routines", "failed during derivation");
function sharedSecret(own, other) {
  if (own.type !== other.type)
    throw opensslFailure("03000065", "digital envelope routines", "different key types", "EVP_");
  if (own.type === "ec") {
    if (own.name !== other.name) throw opensslFailure("1C8000CB", "Provider routines", "mismatching domain parameters");
    return sharedPoint(own.curve, own.secret, other.point);
  }
  if (own.curve.shared === undefined) throw notForKeys();
  const secret = own.curve.shared(own.secret, other.key);
  if (secret.every((byte) => byte === 0)) throw failedDerivation();
  return secret;
}

class DHBitsJob extends Job {
  constructor(mode, ...keys) {
    const other = readKey(keys.slice(0, 5), false);
    const own = readKey(keys.slice(5), true);
    super(mode, () => sharedSecret(own, other).buffer);
  }
}

function requirePoint(curve, bytes) {
  const point = curve.pointOf(bytesOf(bytes));
  if (point === undefined) throw refusal("Failed to convert Buffer to EC_POINT");
  return point;
}

class ECDH {
  #name;
  #curve;
  #secret;
  #point;
  constructor(name) {
    ({ name: this.#name, curve: this.#curve } = CurveKey.named(name));
  }
  generateKeys() {
    this.#secret = drawBelow(this.#curve.order);
    this.#point = this.#curve.publicOf(this.#secret);
  }
  computeSecret(bytes) {
    const point = this.#curve.pointOf(bytesOf(bytes));
    // Node's file makes an error of this text.
    if (point === undefined) return "ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY";
    if (!this.#isWhole()) throw refusal("Invalid key pair", "ERR_CRYPTO_INVALID_KEYPAIR");
    return buffered(sharedPoint(this.#curve, this.#secret, point));
  }
  /** Whether both parts are there and belong together. */
  #isWhole() {
    if (this.#secret === undefined || this.#point === undefined) return false;
    return new CurveKey(this.#name, { secret: this.#secret, point: this.#point }).isWhole();
  }
  getPublicKey(form) {
    if (this.#point === undefined) throw refusal("Failed to get ECDH public key");
    return buffered(new CurveKey(this.#name, { point: this.#point }).rawPublic(form));
  }
  getPrivateKey() {
    if (this.#secret === undefined) throw refusal("Failed to get ECDH private key");
    return buffered(bytesOfNumber(this.#secret));
  }
  setPublicKey(bytes) {
    this.#point = requirePoint(this.#curve, bytes);
  }
  setPrivateKey(bytes) {
    const secret = numberOfBytes(bytesOf(bytes));
    if (!this.#curve.isScalar(secret))
      throw failure(new RangeError("Private key is not valid for specified curve."), "ERR_CRYPTO_INVALID_KEYTYPE");
    this.#secret = secret;
    this.#point = this.#curve.publicOf(secret);
  }
}

function ECDHConvertKey(bytes, name, form) {
  if (bytes.byteLength === 0) return "";
  const { curve, name: known } = CurveKey.named(name);
  return buffered(new CurveKey(known, { point: requirePoint(curve, bytes) }).rawPublic(form));
}

module.exports = { DHBitsJob, ECDH, ECDHConvertKey };
