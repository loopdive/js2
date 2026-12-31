// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Which certificates a program trusts, and whether that of the other side leads to one of them. */
const { library } = requireBuiltin;
const { BLOCKED_KEYS } = library.internalBinding("certificates/blocked-keys");
const { verifyChain } = library.internalBinding("certificates/chain");
const { keyOf } = library.internalBinding("certificates/names");
const { digestNamed } = library.internalBinding("crypto/digests");
const { fitsAlgorithm, isSignedBy, schemeOf } = library.internalBinding("crypto/certificate-signatures");
const { publicKeyOf } = library.internalBinding("crypto/certificates");
const { hexOf } = library.internalBinding("cryptography/der");
const { hashOf } = library.internalBinding("cryptography/hmac");
const { bitsOf } = library.internalBinding("cryptography/number-bytes");

/** Certificates by the name of their subject. */
class TrustStore {
  #bySubject = new Map();
  #below;

  /** What `below` has is here too; it does not get what comes here. */
  constructor(below) {
    this.#below = below;
  }
  add(certificate) {
    const key = keyOf(certificate.subject);
    if (!this.#bySubject.has(key)) this.#bySubject.set(key, []);
    this.#bySubject.get(key).push(certificate);
  }
  issuersNamed(key) {
    return [...(this.#bySubject.get(key) ?? []), ...(this.#below?.issuersNamed(key) ?? [])];
  }
}

/** The bits of work that signatures with a hash withstand (OpenSSL counts the known attacks on the first two). */
const STRENGTH_OF_HASH = { md5: 39, sha1: 63, sha224: 112, sha256: 128, sha384: 192, sha512: 256 };
const STRENGTH_OF_CURVE = { ed25519: 128, ed448: 224 };
const RSA_STEPS = [
  [15360, 256],
  [7680, 192],
  [3072, 128],
  [2048, 112],
  [1024, 80],
];
function strengthOf(pair) {
  if (pair.numbers === undefined) return STRENGTH_OF_CURVE[pair.type] ?? Math.floor(bitsOf(pair.curve.order) / 2);
  return RSA_STEPS.find(([size]) => bitsOf(pair.numbers.n) >= size)?.[1] ?? 0;
}

/** What `read` answers with the key of the certificate, or `other` where js2 cannot read that. */
function withKey(certificate, other, read) {
  try {
    return read(publicKeyOf(certificate));
  } catch {
    return other;
  }
}
const keys = {
  fits: (document, issuer) => withKey(issuer, false, (pair) => fitsAlgorithm(document, pair)),
  isSigned: (document, issuer) => withKey(issuer, false, (pair) => isSignedBy(document, pair)),
  strengthOfKey: (certificate) => withKey(certificate, 0, strengthOf),
  strengthOfSignature(certificate) {
    const { types = [], digest } = schemeOf(certificate) ?? {};
    return (digest === undefined ? STRENGTH_OF_CURVE[types[0]] : STRENGTH_OF_HASH[digest]) ?? 0;
  },
};

const isBlocked = ({ key }) => BLOCKED_KEYS.has(hexOf(hashOf(digestNamed("sha256").make, key)));

/** The chain of the first certificate as far as it is known, and what speaks against it. */
function verify([leaf, ...given], { store, revocations, allowsPartial, isForServer }) {
  const now = Math.floor(Date.now() / 1000);
  const verdict = verifyChain(leaf, given, { issuersNamed: (key) => store.issuersNamed(key), revocations, allowsPartial, isForServer, now, keys }); // prettier-ignore
  const seen = verdict.failure === undefined ? verdict.chain : [...verdict.chain, leaf, ...given];
  return seen.some(isBlocked) ? { chain: verdict.chain, failure: "CERT_REVOKED" } : verdict;
}

module.exports = { TrustStore, verify };
