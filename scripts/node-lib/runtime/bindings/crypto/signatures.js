// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Signatures (`src/crypto/crypto_sig.cc`): of RSA, of curves with a name, Ed25519 and Ed448. */
const { library } = requireBuiltin;
const { bytesOf, failure, lacking, notForKeys, opensslFailure } = library.internalBinding("crypto/bytes");
const { CurveKey } = library.internalBinding("crypto/curve-keys");
const { digestIdentifier } = library.internalBinding("crypto/digest-identifiers");
const { digestNamed, requireDigest } = library.internalBinding("crypto/digests");
const { Job } = library.internalBinding("crypto/jobs");
const { readKey } = library.internalBinding("crypto/key-documents");
const { PADDING } = library.internalBinding("crypto/rsa-keys");
const { DerReader, integer, octets, sequence } = library.internalBinding("cryptography/der");
const { signHash, verifyHash } = library.internalBinding("cryptography/ecdsa");
const { equalBytes } = library.internalBinding("cryptography/equal-bytes");
const { hashOf } = library.internalBinding("cryptography/hmac");
const { bitsOf, bytesOfNumber, numberOfBytes } = library.internalBinding("cryptography/number-bytes");
const { fillRandomly } = library.internalBinding("cryptography/random");
const { drawBelow } = library.internalBinding("cryptography/random-number");
const { privatePower, publicPower, rsaSize } = library.internalBinding("cryptography/rsa");
const { filled, longestSalt, opensPss, sealedPss } = library.internalBinding("cryptography/rsa-padding");

const SIGN = 0;
const TWO_NUMBERS = 1;
/** Lengths of a salt that are no numbers: that of the hash, any or the longest, the longest, and the shorter of both. */
const SALT = { hash: -1, any: -2, longest: -3, anyUpToHash: -4 };

const refused = (number, reason) => opensslFailure(number, "Provider routines", reason);
const tooLarge = () => opensslFailure("0200006E", "rsa routines", "data too large for key size", "RSA_");
const unsupported = () => failure(new Error("Unsupported crypto operation"), "ERR_CRYPTO_UNSUPPORTED_OPERATION");
const invalidDigest = () => refused("1C80007A", "invalid digest");

/** The salt that `given` asks for; undefined where a signature may have any. */
function saltLengthOf({ numbers, restrictions }, given, hashSize, signs) {
  const longest = longestSalt(bitsOf(numbers.n), hashSize);
  const shorter = signs ? Math.min(hashSize, longest) : undefined;
  if (given === undefined) return restrictions ? restrictions.saltLength : shorter;
  if (given === SALT.longest) return longest;
  if (given === SALT.any || given === SALT.anyUpToHash) {
    if (!signs) return undefined;
    if (!restrictions) return given === SALT.any ? longest : shorter;
  }
  const length = given === SALT.hash ? hashSize : given;
  if (length < 0) throw refused("1C800070", "invalid salt length");
  if (length < restrictions?.saltLength) throw refused("1C8000AC", "pss saltlen too small");
  return length;
}

/** How a message is filled, of the ways that sign one. */
function paddingOf({ type, restrictions }, digest, given) {
  const isPss = type === "rsa-pss";
  const padding = given ?? (isPss ? PADDING.pss : PADDING.pkcs1);
  const isKnown = padding !== PADDING.oaep && Object.values(PADDING).includes(padding);
  if (!isKnown || (isPss && padding !== PADDING.pss)) throw refused("1C8000A5", "illegal or unsupported padding mode");
  if (padding === PADDING.none) throw refused("1C8000A8", "invalid padding mode");
  if (padding === PADDING.x931) lacking("RSA_X931_PADDING");
  if (digest.isExtendable || (restrictions && digestNamed(restrictions.hashAlgorithm).make !== digest.make))
    throw refused("1C8000AE", "digest not allowed");
  return padding;
}

/** The older filling, which is the same for the same hash. */
function olderScheme({ numbers }, digest) {
  const block = (hash) => filled(1, sequence(digestIdentifier(digest), octets(hash)), rsaSize(numbers), fillRandomly);
  return {
    seal(hash) {
      const sealed = block(hash);
      if (sealed === undefined) throw opensslFailure("02000070", "rsa routines", "digest too big for rsa key", "RSA_");
      return sealed;
    },
    opens(sealed, hash) {
      const expected = block(hash);
      return expected !== undefined && equalBytes(sealed, expected);
    },
  };
}

function pssScheme(pair, digest, saltLength, signs) {
  const { numbers, restrictions } = pair;
  const bits = bitsOf(numbers.n);
  const maskDigest = restrictions ? digestNamed(restrictions.mgf1HashAlgorithm) : digest;
  const hashes = { make: digest.make, makeMask: maskDigest.make };
  const salt = saltLengthOf(pair, saltLength, digest.make().size, signs);
  return {
    seal(hash) {
      const sealed = salt < 0 ? undefined : sealedPss(hashes, hash, fillRandomly(new Uint8Array(salt)), bits);
      if (sealed === undefined) throw tooLarge();
      return sealed;
    },
    opens: (sealed, hash) => opensPss(hashes, hash, sealed, bits, salt),
  };
}

const rsaSigner = (pair, digest, { padding, saltLength }, signs) => {
  const isOlder = paddingOf(pair, digest, padding) === PADDING.pkcs1;
  const scheme = isOlder ? olderScheme(pair, digest) : pssScheme(pair, digest, saltLength, signs);
  return {
    sign(hash) {
      const signature = privatePower(pair.numbers, scheme.seal(hash));
      if (signature === undefined) throw tooLarge();
      return signature;
    },
    verify(hash, signature) {
      const isWhole = signature.length === rsaSize(pair.numbers);
      const sealed = isWhole ? publicPower(pair.numbers, signature) : undefined;
      return sealed !== undefined && scheme.opens(sealed, hash);
    },
  };
};

/** The two numbers of a signature, or undefined where `signature` holds none. */
function readNumbers(signature, size, encoding) {
  if (encoding === TWO_NUMBERS)
    return signature.length === 2 * size
      ? [signature.slice(0, size), signature.slice(size)].map(numberOfBytes)
      : undefined;
  try {
    const reader = DerReader.outer(signature);
    const numbers = [reader.integer(), reader.integer()];
    // Only one way to write them counts, or anybody could make another signature of one.
    return equalBytes(sequence(...numbers.map(integer)), signature) ? numbers : undefined;
  } catch {
    return undefined;
  }
}

function curveSigner({ curve, secret, point }, digest, { encoding }) {
  if (digest.isExtendable) throw invalidDigest();
  const size = CurveKey.scalarSize(curve);
  return {
    sign(hash) {
      const numbers = signHash(curve, secret, hash, () => drawBelow(curve.order));
      if (encoding !== TWO_NUMBERS) return sequence(...numbers.map(integer));
      const signature = new Uint8Array(2 * size);
      numbers.forEach((number, index) => signature.set(bytesOfNumber(number, size), index * size));
      return signature;
    },
    verify(hash, signature) {
      const numbers = readNumbers(signature, size, encoding);
      return numbers !== undefined && verifyHash(curve, point, hash, numbers);
    },
  };
}

/** What signs hashes, and tells a signature from others. */
function signerOf(pair, digest, options, signs) {
  if (pair.curve === undefined) return rsaSigner(pair, digest, options, signs);
  if (pair.type === "ec") return curveSigner(pair, digest, options);
  throw pair.curve.sign === undefined ? notForKeys() : unsupported();
}

/** The signature of `message` by a private key; `digest` is undefined for Ed25519. */
function signatureOf(pair, digest, options, message) {
  if (digest === undefined) return pair.curve.sign(pair.secret, message, new Uint8Array(0));
  return signerOf(pair, digest, options, true).sign(hashOf(digest.make, message));
}
/** Whether `signature` is one of `message`, made in the same way. */
function isSignature(pair, digest, options, message, signature) {
  if (digest === undefined) return pair.curve.verify(pair.key, message, signature, new Uint8Array(0));
  return signerOf(pair, digest, options, false).verify(hashOf(digest.make, message), signature);
}

/** The hash that a key signs where the caller names none. */
const usualDigest = (pair) => digestNamed(pair.restrictions?.hashAlgorithm ?? "sha256");

/** `crypto.sign`, `crypto.verify`, and those of `crypto.subtle`. */
class SignJob extends Job {
  constructor(mode, use, ...rest) {
    const signs = use === SIGN;
    const pair = readKey(rest.splice(0, 5), signs);
    const [data, name, saltLength, padding, encoding, context, signature] = rest;
    const digest = typeof name === "string" ? requireDigest(name) : undefined;
    const label = context === undefined ? new Uint8Array(0) : bytesOf(context);
    if (label.length > 255)
      throw failure(new RangeError("context string must be at most 255 bytes"), "ERR_OUT_OF_RANGE");
    super(mode, () => {
      const [message, given] = [bytesOf(data), signs ? undefined : bytesOf(signature)];
      const { curve } = pair;
      if (curve?.verify !== undefined) {
        if (digest !== undefined) throw invalidDigest();
        return signs ? curve.sign(pair.secret, message, label).buffer : curve.verify(pair.key, message, given, label);
      }
      if (label.length > 0) throw failure(new Error("Context parameter is unsupported"), "ERR_CRYPTO_OPERATION_FAILED");
      const used = digest ?? usualDigest(pair);
      const signer = signerOf(pair, used, { padding, saltLength, encoding }, signs);
      const hash = hashOf(used.make, message);
      return signs ? signer.sign(hash).buffer : signer.verify(hash, given);
    });
  }
}

/** What `Sign` and `Verify` have in common: the message comes in parts. */
class Signing {
  #digest;
  #hasher;
  init(name) {
    this.#digest = digestNamed(name);
    if (this.#digest === undefined) throw failure(new TypeError("Invalid digest"), "ERR_CRYPTO_INVALID_DIGEST");
    this.#hasher = this.#digest.make();
  }
  update(data, encoding) {
    this.#hasher.update(bytesOf(data, encoding));
  }
  /** Once only. */
  finish() {
    if (this.#hasher === undefined) throw failure(new Error("Not initialised"), "ERR_CRYPTO_INVALID_STATE");
    // What OpenSSL says of a hash whose length nobody told.
    if (this.#digest.isExtendable)
      throw opensslFailure("078C0100", "common libcrypto routines", "malloc failure", "CRYPTO_");
    const hash = this.#hasher.finish();
    this.#hasher = undefined;
    return [this.#digest, hash];
  }
}

class Sign extends Signing {
  sign(...given) {
    const pair = readKey(given, true);
    const [padding, saltLength, encoding] = given.slice(5);
    if (pair.curve?.verify !== undefined) throw unsupported();
    const [digest, hash] = this.finish();
    const bytes = signerOf(pair, digest, { padding, saltLength, encoding }, true).sign(hash);
    return requireBuiltin("buffer").Buffer.from(bytes.buffer);
  }
}

class Verify extends Signing {
  verify(...given) {
    const pair = readKey(given, false);
    const [signature, padding, saltLength, encoding] = given.slice(5);
    if (pair.curve?.verify !== undefined) throw unsupported();
    const bytes = bytesOf(signature);
    if (encoding === TWO_NUMBERS && pair.type === "ec" && bytes.length !== 2 * CurveKey.scalarSize(pair.curve))
      throw failure(new Error("Malformed signature"), "ERR_CRYPTO_OPERATION_FAILED");
    const [digest, hash] = this.finish();
    if (pair.curve !== undefined) return signerOf(pair, digest, { encoding }, false).verify(hash, bytes);
    try {
      return signerOf(pair, digest, { padding, saltLength }, false).verify(hash, bytes);
    } catch {
      // Node answers so where OpenSSL refuses what the caller asked for.
      return false;
    }
  }
}

module.exports = { SALT, Sign, SignJob, Verify, isSignature, signatureOf };
