// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * Node's C++ over OpenSSL (`src/crypto/`), as far as js2 has it: hashes and codes, random numbers, derived and secret
 * keys. Ciphers, signatures, key pairs and certificates are absent, and say so by their names.
 */
const { library } = requireBuiltin;
const { hashNames, requireDigest, digestNamed } = library.internalBinding("crypto/digests");
const { bytesOf, equalBytes, failure } = library.internalBinding("crypto/bytes");
const { Job, ...jobModes } = library.internalBinding("crypto/jobs");
const { Hmac } = library.internalBinding("digests/hmac");
const { randomFillSync, RandomBytesJob, RandomPrimeJob, CheckPrimeJob } = library.internalBinding("crypto/random");
const [kSignJobModeSign, kSignJobModeVerify] = [0, 1];

/** `crypto.subtle.digest`. */
class HashJob extends Job {
  constructor(mode, name, data, bits) {
    const { make } = digestNamed(name);
    super(mode, () => {
      const hasher = make();
      hasher.update(bytesOf(data));
      return hasher.finish(bits === undefined ? undefined : bits / 8).buffer;
    });
  }
}

/** `crypto.subtle.sign` and `verify` with HMAC. */
class HmacJob extends Job {
  constructor(mode, use, name, key, data, signature) {
    const { make } = requireDigest(name);
    super(mode, () => {
      const code = Hmac.of(make, bytesOf(key));
      code.update(bytesOf(data));
      const bytes = code.finish();
      return use === kSignJobModeSign ? bytes.buffer : equalBytes(bytes, bytesOf(signature));
    });
  }
}

const isBytes = (value) => ArrayBuffer.isView(value) || requireBuiltin("internal/util/types").isAnyArrayBuffer(value);

function timingSafeEqual(...buffers) {
  buffers.slice(0, 2).forEach((buffer, index) => {
    if (isBytes(buffer)) return;
    const text = `The "buf${index + 1}" argument must be an instance of ArrayBuffer, Buffer, TypedArray, or DataView.`;
    throw failure(new TypeError(text), "ERR_INVALID_ARG_TYPE");
  });
  const [first, second] = buffers.map(bytesOf);
  if (first.length === second.length) return equalBytes(first, second);
  const refusal = new RangeError("Input buffers must have the same byte length");
  throw failure(refusal, "ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH");
}

/** Numbers for `names`, which only tell them apart. */
const numbered = (...names) => Object.fromEntries(names.map((name, index) => [name, index]));

const checkFlag = (name) => `X509_CHECK_FLAG_${name}`;

/** js2's own certificates do not exist, so none has a member. */
const createX509CertificateClass = (create) => {
  class NativeX509Certificate {}
  absent(NativeX509Certificate.prototype, ["parse"]);
  return create(NativeX509Certificate);
};

Object.assign(
  module.exports,
  library.internalBinding("crypto/hashes"),
  library.internalBinding("crypto/keys"),
  library.internalBinding("crypto/derivations"),
  jobModes,
  { randomFillSync, RandomBytesJob, RandomPrimeJob, CheckPrimeJob, HashJob, HmacJob, timingSafeEqual },
  { kSignJobModeSign, kSignJobModeVerify },
  {
    getHashes: () => hashNames,
    getCiphers: () => [],
    getCurves: () => [],
    getMacs: () => ["hmac"],
    /** Node looks a hash up by a number where C++ has given it one. */
    getCachedAliases: () => ({ __proto__: null }),
    getCachedMacAliases: () => ({ __proto__: null }),
    getFipsCrypto: () => 0,
    getFipsCryptoGeneration: () => 0,
    getOpenSSLSecLevelCrypto: () => 1,
    isKeyAlgorithmAvailable: () => false,
    isX509Certificate: () => false,
    createX509CertificateClass,
    secureHeapUsed: () => undefined,
    secureBuffer: (size) => new Uint8Array(size),
  },
  numbered("kKeyFormatDER", "kKeyFormatPEM", "kKeyFormatJWK", "kKeyFormatRawPublic", "kKeyFormatRawPrivate"),
  { kKeyFormatRawSeed: 5, kKeyFormatStore: 6 },
  numbered("kKeyEncodingPKCS1", "kKeyEncodingPKCS8", "kKeyEncodingSPKI", "kKeyEncodingSEC1"),
  numbered("kWebCryptoKeyFormatRaw", "kWebCryptoKeyFormatPKCS8", "kWebCryptoKeyFormatSPKI"),
  numbered("kWebCryptoCipherEncrypt", "kWebCryptoCipherDecrypt"),
  numbered("kKeyVariantRSA_SSA_PKCS1_v1_5", "kKeyVariantRSA_PSS", "kKeyVariantRSA_OAEP"),
  numbered(
    ...["CTR", "CBC", "GCM", "KW"].flatMap((mode) => [128, 192, 256].map((bits) => `kKeyVariantAES_${mode}_${bits}`)),
  ),
  numbered("kSigEncDER", "kSigEncP1363"),
  numbered("kTypeArgon2d", "kTypeArgon2i", "kTypeArgon2id"),
  numbered(
    ...["ALWAYS_CHECK_SUBJECT", "NEVER_CHECK_SUBJECT", "NO_WILDCARDS", "NO_PARTIAL_WILDCARDS"].map(checkFlag),
    ...["MULTI_LABEL_WILDCARDS", "SINGLE_LABEL_SUBDOMAINS"].map(checkFlag),
  ),
  numbered("OPENSSL_EC_EXPLICIT_CURVE", "OPENSSL_EC_NAMED_CURVE"),
  // As in a Node over an OpenSSL without them, which Node's files ask.
  { Argon2Job: undefined, KmacJob: undefined, setEngine: undefined },
  { kKeyVariantAES_OCB_128: undefined, kKeyVariantAES_OCB_192: undefined, kKeyVariantAES_OCB_256: undefined },
);
absent(module.exports, [
  "AESCipherJob",
  "ChaCha20Poly1305CipherJob",
  "CipherBase",
  "DHBitsJob",
  "DhKeyPairGenJob",
  "DiffieHellman",
  "DiffieHellmanGroup",
  "DsaKeyPairGenJob",
  "ECDH",
  "ECDHConvertKey",
  "EcKeyPairGenJob",
  "KEMDecapsulateJob",
  "KEMEncapsulateJob",
  "KangarooTwelveJob",
  "Mac",
  "NamedKeyPairGenJob",
  "RSACipherJob",
  "RsaKeyPairGenJob",
  "Sign",
  "SignJob",
  "TurboShakeJob",
  "Verify",
  "certExportChallenge",
  "certExportPublicKey",
  "certVerifySpkac",
  "getCipherInfo",
  "parsePKCS12",
  "privateDecrypt",
  "privateEncrypt",
  "publicDecrypt",
  "publicEncrypt",
  "setFipsCrypto",
]);
