// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Secret keys (`src/crypto/crypto_keys.cc`), and the classes below Node's `KeyObject` and `CryptoKey`. */
const { bytesOf, equalBytes } = requireBuiltin.library.internalBinding("crypto/bytes");
const { fill } = requireBuiltin.library.internalBinding("crypto/random");
const { Job } = requireBuiltin.library.internalBinding("crypto/jobs");
const [kKeyTypeSecret, kKeyTypePublic, kKeyTypePrivate] = [0, 1, 2];

/** What js2 lacks of a key. */
const LACKING = {};
absent(LACKING, ["publicOrPrivateKeys"]);

class KeyObjectHandle {
  secret;
  init(type, data) {
    if (type !== kKeyTypeSecret) LACKING.publicOrPrivateKeys();
    this.secret = bytesOf(data).slice();
  }
  getKeyType() {
    return kKeyTypeSecret;
  }
  getSymmetricKeySize() {
    return this.secret.length;
  }
  export() {
    return requireBuiltin("buffer").Buffer.from(this.secret);
  }
  exportJwk(jwk) {
    return Object.assign(jwk, { kty: "oct", k: this.export().toString("base64url") });
  }
  equals(other) {
    return equalBytes(this.secret, other.secret);
  }
}

class SecretKeyGenJob extends Job {
  constructor(mode, bits) {
    super(mode, () => {
      const handle = new KeyObjectHandle();
      handle.init(kKeyTypeSecret, fill(new Uint8Array(Math.floor(bits / 8))));
      return handle;
    });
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

module.exports = {
  kKeyTypeSecret,
  kKeyTypePublic,
  kKeyTypePrivate,
  KeyObjectHandle,
  SecretKeyGenJob,
  createNativeKeyObjectClass: (create) => create(keyObjects.Native),
  isKeyObject: keyObjects.isNative,
  getKeyObjectSlots: keyObjects.slots,
  createCryptoKeyClass: (create) => create(cryptoKeys.Native),
  isCryptoKey: cryptoKeys.isNative,
  getCryptoKeySlots: cryptoKeys.slots,
};
