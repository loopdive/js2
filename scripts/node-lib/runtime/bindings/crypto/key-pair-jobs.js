// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** New pairs of keys (`src/crypto/crypto_keygen.h`): of RSA, of curves with a name, and those that are bytes alone. */
const { library } = requireBuiltin;
const { failure } = library.internalBinding("crypto/bytes");
const { knownCipher } = library.internalBinding("crypto/cipher-list");
const { CurveKey } = library.internalBinding("crypto/curve-keys");
const { digestName, isNamed } = library.internalBinding("crypto/digest-identifiers");
const { digestNamed } = library.internalBinding("crypto/digests");
const { Job, kCryptoJobWebCrypto } = library.internalBinding("crypto/jobs");
const { writePrivate, writePublic } = library.internalBinding("crypto/key-documents");
const { kKeyTypePrivate, kKeyTypePublic } = library.internalBinding("crypto/key-encodings");
const { KeyObjectHandle, cryptoKeyOf } = library.internalBinding("crypto/keys");
const { RAW_TYPES, RawKey } = library.internalBinding("crypto/raw-keys");
const { RsaKey } = library.internalBinding("crypto/rsa-keys");
const { fillRandomly } = library.internalBinding("cryptography/random");
const { drawBelow } = library.internalBinding("cryptography/random-number");
const { generateRsa } = library.internalBinding("cryptography/rsa");
const KEY_VARIANT_PSS = 1;
const EXPLICIT_CURVE = 0;

/** Both parts in the form that the caller asked for: `forms` are Node's arguments behind those of the algorithm. */
class KeyPairGenJob extends Job {
  constructor(mode, generate, forms) {
    const handles = (pair) => [kKeyTypePublic, kKeyTypePrivate].map((type) => KeyObjectHandle.ofPair(type, pair));
    if (mode === kCryptoJobWebCrypto) {
      const [algorithm, publicUsages, privateUsages, isExtractable] = forms;
      super(mode, () => {
        const [publicHandle, privateHandle] = handles(generate());
        return {
          publicKey: cryptoKeyOf(publicHandle, algorithm, publicUsages, true),
          privateKey: cryptoKeyOf(privateHandle, algorithm, privateUsages, isExtractable),
        };
      });
      return;
    }
    const [publicFormat, publicType, privateFormat, privateType, cipher, passphrase] = forms;
    if (typeof cipher === "string") knownCipher(cipher);
    super(mode, () => {
      const pair = generate();
      const [publicHandle, privateHandle] = handles(pair);
      return [
        publicFormat === undefined ? publicHandle : writePublic(pair, publicFormat, publicType),
        privateFormat === undefined
          ? privateHandle
          : writePrivate(pair, privateFormat, privateType, cipher, passphrase),
      ];
    });
  }
}

/** What a key of the type `rsa-pss` is for; undefined where the caller said nothing. */
function restrictionsOf(hash, maskHash, salt) {
  if (hash === undefined && maskHash === undefined && salt === undefined) return undefined;
  const digest = (name, kind) => {
    const found = digestNamed(name);
    if (found === undefined) throw failure(new TypeError(`Invalid ${kind}: ${name}`), "ERR_CRYPTO_INVALID_DIGEST");
    return found;
  };
  const main = digest(hash ?? "sha1", "digest");
  const mask = maskHash === undefined ? main : digest(maskHash, "MGF1 digest");
  // Node's C++ goes on without what no document can name.
  if (![main, mask].every(isNamed)) return undefined;
  const saltLength = salt ?? (hash === undefined ? 20 : main.make().size);
  return { hashAlgorithm: digestName(main), mgf1HashAlgorithm: digestName(mask), saltLength };
}

const FEWEST_BITS = 512;

class RsaKeyPairGenJob extends KeyPairGenJob {
  constructor(mode, variant, bits, exponent, ...rest) {
    const isPss = variant === KEY_VARIANT_PSS;
    const restrictions = isPss ? restrictionsOf(...rest.splice(0, 3)) : undefined;
    super(
      mode,
      () => {
        if (exponent % 2 === 0 || exponent < 3)
          throw new Error("error:020000B2:rsa routines::pub exponent out of range");
        if (bits < FEWEST_BITS) throw new Error("error:1C8000AB:Provider routines::key size too small");
        return new RsaKey(generateRsa(bits, BigInt(exponent), fillRandomly), isPss ? "rsa-pss" : "rsa", restrictions);
      },
      rest,
    );
  }
}

class EcKeyPairGenJob extends KeyPairGenJob {
  constructor(mode, name, encoding, ...forms) {
    const { name: known, curve } = CurveKey.named(name);
    const isExplicit = encoding === EXPLICIT_CURVE;
    const generate = () => new CurveKey(known, { secret: drawBelow(curve.order), isExplicit });
    super(mode, generate, forms);
  }
}

class NamedKeyPairGenJob extends KeyPairGenJob {
  constructor(mode, name, ...forms) {
    const type = mode === kCryptoJobWebCrypto ? name.toLowerCase() : name;
    if (!RAW_TYPES.includes(type)) {
      const text = `The argument 'type' must be a supported key type. Received '${name}'`;
      throw failure(new TypeError(text), "ERR_INVALID_ARG_VALUE");
    }
    super(mode, () => RawKey.generate(type), forms);
  }
}

module.exports = { EcKeyPairGenJob, NamedKeyPairGenJob, RsaKeyPairGenJob };
