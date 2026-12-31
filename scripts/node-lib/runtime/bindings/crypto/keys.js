// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Secret keys (`src/crypto/crypto_keys.cc`), and the classes below Node's `KeyObject` and `CryptoKey`. */
const { library } = requireBuiltin;
const { bytesOf, encoded, failure, lacking } = library.internalBinding("crypto/bytes");
const { equalBytes } = library.internalBinding("cryptography/equal-bytes");
const { fillRandomly } = library.internalBinding("cryptography/random");
const { Job, kCryptoJobWebCrypto } = library.internalBinding("crypto/jobs");
const [kKeyTypeSecret, kKeyTypePublic, kKeyTypePrivate] = [0, 1, 2];

const kKeyFormatJWK = 2;

/** The bytes of a secret key as a JSON Web Key. */
function secretOfJwk({ kty, k }) {
  if (kty !== "oct" || typeof k !== "string")
    throw failure(new TypeError("Invalid JWK secret key format"), "ERR_CRYPTO_INVALID_JWK");
  return new Uint8Array(bytesOf(k, "base64url"));
}

class KeyObjectHandle {
  secret;
  init(type, data, format) {
    if (type !== kKeyTypeSecret) lacking("publicOrPrivateKeys");
    this.secret = format === kKeyFormatJWK ? secretOfJwk(data) : bytesOf(data).slice();
  }
  getKeyType() {
    return kKeyTypeSecret;
  }
  getSymmetricKeySize() {
    return this.secret.length;
  }
  export() {
    // In memory of its own: Node hands its `buffer` out.
    return encoded(this.secret.slice());
  }
  exportJwk(jwk) {
    return Object.assign(jwk, { kty: "oct", k: this.export().toString("base64url") });
  }
  equals(other) {
    return equalBytes(this.secret, other.secret);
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
      return isWebCrypto ? new InternalCryptoKey(handle, algorithm, usages, isExtractable) : handle;
    });
  }
}

module.exports = {
  kKeyTypeSecret,
  kKeyTypePublic,
  kKeyTypePrivate,
  KeyObjectHandle,
  SecretKeyGenJob,
  createNativeKeyObjectClass: (create) => create(keyObjects.Native),
  isKeyObject: keyObjects.isNative,
  getKeyObjectSlots: keyObjects.slots,
  createCryptoKeyClass,
  isCryptoKey: cryptoKeys.isNative,
  getCryptoKeySlots: cryptoKeys.slots,
};
