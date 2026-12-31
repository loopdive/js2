// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * Node's C++ over OpenSSL (`src/crypto/`), as far as js2 has it: hashes and codes, random numbers, derived and secret
 * keys, ciphers, key pairs, signatures, certificates, and what TLS connections have in common. DSA and Diffie-Hellman
 * groups are absent, and say so by their names.
 */
const { library } = requireBuiltin;
const { hashNames, requireDigest } = library.internalBinding("crypto/digests");
const { bytesOf, failure } = library.internalBinding("crypto/bytes");
const { Job, ...jobModes } = library.internalBinding("crypto/jobs");
const { equalBytes } = library.internalBinding("cryptography/equal-bytes");
const { Hmac } = library.internalBinding("cryptography/hmac");
const { randomFillSync, RandomBytesJob, RandomPrimeJob, CheckPrimeJob } = library.internalBinding("crypto/random");
const { AES_VARIANTS, ...cipherUses } = library.internalBinding("crypto/aes-variants");
const { numbered, ...keyEncodings } = library.internalBinding("crypto/key-encodings");
/** A program holds this only where it asks for a cipher. */
const cipherList = () => library.internalBinding("crypto/cipher-list");
const rsaCiphers = () => library.internalBinding("crypto/rsa-ciphers");
const { cryptoKeyOf: _, ...keys } = library.internalBinding("crypto/keys");
const [kSignJobModeSign, kSignJobModeVerify] = [0, 1];

/** `crypto.subtle.digest`. */
class HashJob extends Job {
  constructor(mode, name, data, bits) {
    const { make } = requireDigest(name);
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

function timingSafeEqual(first, second) {
  for (const [name, value] of Object.entries({ buf1: first, buf2: second }))
    if (!isBytes(value)) {
      const text = `The "${name}" argument must be an instance of ArrayBuffer, Buffer, TypedArray, or DataView.`;
      throw failure(new TypeError(text), "ERR_INVALID_ARG_TYPE");
    }
  if (first.byteLength === second.byteLength) return equalBytes(bytesOf(first), bytesOf(second));
  const refusal = new RangeError("Input buffers must have the same byte length");
  throw failure(refusal, "ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH");
}

Object.assign(
  module.exports,
  library.internalBinding("crypto/hashes"),
  keys,
  library.internalBinding("crypto/derivations"),
  jobModes,
  { randomFillSync, RandomBytesJob, RandomPrimeJob, CheckPrimeJob, HashJob, HmacJob, timingSafeEqual },
  cipherUses,
  { kSignJobModeSign, kSignJobModeVerify, RSA_PKCS1_PSS_PADDING: 6 },
  {
    getHashes: () => hashNames,
    getCiphers: () => cipherList().getCiphers(),
    getCipherInfo: (...given) => cipherList().getCipherInfo(...given),
    publicEncrypt: (...given) => rsaCiphers().publicEncrypt(...given),
    publicDecrypt: (...given) => rsaCiphers().publicDecrypt(...given),
    privateEncrypt: (...given) => rsaCiphers().privateEncrypt(...given),
    privateDecrypt: (...given) => rsaCiphers().privateDecrypt(...given),
    getCurves: () => library.internalBinding("cryptography/named-curves").curveNames.toSorted(),
    getMacs: () => ["hmac"],
    /** Node looks a hash up by a number where C++ has given it one. */
    getCachedAliases: () => ({ __proto__: null }),
    getCachedMacAliases: () => ({ __proto__: null }),
    getFipsCrypto: () => 0,
    getFipsCryptoGeneration: () => 0,
    getOpenSSLSecLevelCrypto: () => 2,
    isKeyAlgorithmAvailable: (name) => ["Ed25519", "Ed448", "X25519", "X448"].includes(name),
    secureHeapUsed: () => undefined,
    secureBuffer: (size) => new Uint8Array(size),
  },
  keyEncodings,
  numbered("kWebCryptoKeyFormatRaw", "kWebCryptoKeyFormatPKCS8", "kWebCryptoKeyFormatSPKI"),
  numbered(...AES_VARIANTS.map(({ constant }) => constant)),
  numbered("kKeyVariantRSA_SSA_PKCS1_v1_5", "kKeyVariantRSA_PSS", "kKeyVariantRSA_OAEP"),
  numbered("kSigEncDER", "kSigEncP1363"),
  numbered("kTypeArgon2d", "kTypeArgon2i", "kTypeArgon2id"),
  {
    X509_CHECK_FLAG_ALWAYS_CHECK_SUBJECT: 0x01,
    X509_CHECK_FLAG_NO_WILDCARDS: 0x02,
    X509_CHECK_FLAG_NO_PARTIAL_WILDCARDS: 0x04,
    X509_CHECK_FLAG_MULTI_LABEL_WILDCARDS: 0x08,
    X509_CHECK_FLAG_SINGLE_LABEL_SUBDOMAINS: 0x10,
    X509_CHECK_FLAG_NEVER_CHECK_SUBJECT: 0x20,
  },
  numbered("OPENSSL_EC_EXPLICIT_CURVE", "OPENSSL_EC_NAMED_CURVE"),
  // As in a Node over an OpenSSL without them, which Node's files ask.
  { Argon2Job: undefined, KmacJob: undefined, setEngine: undefined },
);
/** Members of a part that a program holds only with the file of Node that takes them. */
function addLate(load, ...names) {
  for (const name of names)
    Object.defineProperty(module.exports, name, { configurable: true, enumerable: true, get: () => load()[name] });
}
addLate(() => library.internalBinding("crypto/ciphers"), "CipherBase");
addLate(() => library.internalBinding("crypto/cipher-jobs"), "AESCipherJob", "ChaCha20Poly1305CipherJob");
addLate(
  () => library.internalBinding("crypto/key-pair-jobs"),
  ...["EcKeyPairGenJob", "NamedKeyPairGenJob", "RsaKeyPairGenJob"],
);
addLate(() => library.internalBinding("crypto/key-agreement"), "DHBitsJob", "ECDH", "ECDHConvertKey");
addLate(() => library.internalBinding("crypto/signatures"), "Sign", "SignJob", "Verify");
addLate(rsaCiphers, "RSACipherJob");
addLate(() => library.internalBinding("crypto/certificates"), "createX509CertificateClass", "isX509Certificate");
addLate(
  () => library.internalBinding("crypto/signed-requests"),
  ...["certExportChallenge", "certExportPublicKey", "certVerifySpkac"],
);
const secureContext = () => library.internalBinding("tls/secure-context");
// Node's files over it ask at once for the class.
addLate(
  () =>
    library.hasBinding("tls/secure-context")
      ? secureContext()
      : {
          SecureContext: class {
            constructor() {
              secureContext();
            }
          },
        },
  "SecureContext",
);
// `tls` takes them when it loads, also in a program that calls none.
const fromRoots = (name) => [name, (given) => library.internalBinding("tls/roots")[name](given)];
Object.assign(module.exports, {
  ...Object.fromEntries(
    [
      ...["getBundledRootCertificates", "getExtraCACertificates", "getSystemCACertificates"],
      ...["getUserRootCertificates", "resetRootCertStore"],
    ].map(fromRoots),
  ),
  getSSLCiphers: () => library.internalBinding("tls-protocol/suites").SUITES.map(({ name }) => name),
  getCertificateCompressionAlgorithms: () => [],
  /** They are read when a connection needs one. */
  startLoadingCertificatesOffThread: () => {},
});
absent(module.exports, [
  "DhKeyPairGenJob",
  "DiffieHellman",
  "DiffieHellmanGroup",
  "DsaKeyPairGenJob",
  "KEMDecapsulateJob",
  "KEMEncapsulateJob",
  "KangarooTwelveJob",
  "Mac",
  "TurboShakeJob",
  "parsePKCS12",
  "setFipsCrypto",
]);
