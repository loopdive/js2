// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Keys (`src/crypto/crypto_keys.cc`), and the classes below Node's `KeyObject` and `CryptoKey`. */
const { library } = requireBuiltin;
const { bytesOf, encoded, failure } = library.internalBinding("crypto/bytes");
const { equalBytes } = library.internalBinding("cryptography/equal-bytes");
const { fillRandomly } = library.internalBinding("cryptography/random");
const { Job, kCryptoJobWebCrypto } = library.internalBinding("crypto/jobs");
const { kKeyFormatJWK, kKeyEncodingPKCS8, kKeyFormatDER, ...encodings } =
  library.internalBinding("crypto/key-encodings");
const { kKeyTypeSecret, kKeyTypePrivate } = encodings;
/** A program holds this only where it can have a key of two parts. */
const documents = () => library.internalBinding("crypto/key-documents");

/** The bytes of a secret key as a JSON Web Key. */
function secretOfJwk({ kty, k }) {
  if (kty !== "oct" || typeof k !== "string")
    throw failure(new TypeError("Invalid JWK secret key format"), "ERR_CRYPTO_INVALID_JWK");
  return new Uint8Array(bytesOf(k, "base64url"));
}

class KeyObjectHandle {
  #type = kKeyTypeSecret;
  secret;
  /** A key of two parts; one that stands for the public part alone may know the private one too. */
  pair;

  static ofPair(type, pair) {
    const handle = new KeyObjectHandle();
    handle.#type = type;
    handle.pair = pair;
    return handle;
  }
  init(type, data, format, ...rest) {
    this.#type = type;
    if (type !== kKeyTypeSecret) this.pair = documents().readKey([data, format, ...rest], this.#isPrivate);
    else this.secret = format === kKeyFormatJWK ? secretOfJwk(data) : bytesOf(data).slice();
  }
  get #isPrivate() {
    return this.#type === kKeyTypePrivate;
  }
  getKeyType() {
    return this.#type;
  }
  getSymmetricKeySize() {
    return this.secret.length;
  }
  export(...form) {
    // In memory of its own: Node hands its `buffer` out.
    if (this.#type === kKeyTypeSecret) return encoded(this.secret.slice());
    return this.#isPrivate ? documents().writePrivate(this.pair, ...form) : documents().writePublic(this.pair, ...form);
  }
  exportJwk(jwk, takesPss) {
    if (this.#type !== kKeyTypeSecret)
      return Object.assign(jwk, documents().writeJwk(this.pair, this.#isPrivate, takesPss));
    return Object.assign(jwk, { kty: "oct", k: this.export().toString("base64url") });
  }
  equals(other) {
    return this.pair === undefined ? equalBytes(this.secret, other.secret) : this.pair.equals(other.pair);
  }

  getAsymmetricKeyType() {
    return this.pair.type;
  }
  keyDetail(target) {
    return Object.assign(target, this.pair === undefined ? { length: 8 * this.secret.length } : this.pair.details());
  }
  checkEcKeyData() {
    return this.pair.isWhole();
  }
  #raw(isPrivate, isCurve, form) {
    if ((this.pair.type === "ec") !== isCurve) throw documents().incompatible();
    return documents().writeRaw(this.pair, isPrivate, form);
  }
  rawPublicKey() {
    return this.#raw(false, false);
  }
  rawPrivateKey() {
    return this.#raw(true, false);
  }
  rawSeed() {
    throw documents().incompatible();
  }
  exportECPublicRaw(form) {
    return this.#raw(false, true, form);
  }
  exportECPrivateRaw() {
    return this.#raw(true, true);
  }
  exportECPrivatePkcs8() {
    return this.export(kKeyFormatDER, kKeyEncodingPKCS8);
  }
}

/** A class whose instances keep `slotsOf(...arguments)` where only the binding finds them. */
function slotted(slotsOf) {
  const kept = new WeakMap();
  class Native {
    constructor(...given) {
      kept.set(this, slotsOf(...given));
    }
  }
  return { Native, isNative: (value) => kept.has(value), slots: (value) => kept.get(value)?.slice() };
}

const keyObjects = slotted((handle) => [handle.getKeyType(), handle]);
const cryptoKeys = slotted((handle, algorithm, usages, isExtractable, second, seed) => [
  handle?.getKeyType(),
  isExtractable,
  algorithm,
  usages,
  handle,
  second,
  seed,
]);

/** The class that Node made of `cryptoKeys.Native` for its own use. */
let InternalCryptoKey;
function createCryptoKeyClass(create) {
  const classes = create(cryptoKeys.Native);
  [, InternalCryptoKey] = classes;
  return classes;
}

/** A key for WebCrypto; `usages` are bits. */
const cryptoKeyOf = (handle, algorithm, usages, isExtractable) =>
  new InternalCryptoKey(handle, algorithm, usages, isExtractable);

/** `bits` random bits, where WebCrypto may ask for less than whole bytes. */
function randomSecret(bits) {
  const secret = fillRandomly(new Uint8Array(Math.ceil(bits / 8)));
  if (bits % 8 !== 0) secret[secret.length - 1] &= 0xff << (8 - (bits % 8));
  return secret;
}

class SecretKeyGenJob extends Job {
  constructor(mode, bits, algorithm, usages, isExtractable) {
    super(mode, () => {
      const isWebCrypto = mode === kCryptoJobWebCrypto;
      const handle = new KeyObjectHandle();
      handle.init(kKeyTypeSecret, randomSecret(isWebCrypto ? bits : bits - (bits % 8)));
      return isWebCrypto ? cryptoKeyOf(handle, algorithm, usages, isExtractable) : handle;
    });
  }
}

module.exports = {
  KeyObjectHandle,
  cryptoKeyOf,
  SecretKeyGenJob,
  createNativeKeyObjectClass: (create) => create(keyObjects.Native),
  isKeyObject: keyObjects.isNative,
  getKeyObjectSlots: keyObjects.slots,
  createCryptoKeyClass,
  isCryptoKey: cryptoKeys.isNative,
  getCryptoKeySlots: cryptoKeys.slots,
};
