// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Messages that RSA itself hides (`PublicKeyCipher` in `src/crypto/crypto_cipher.cc`, `RSACipherJob` in `crypto_rsa.cc`). */
const { library } = requireBuiltin;
const { bytesOf, failure, notForKeys, opensslFailure } = library.internalBinding("crypto/bytes");
const { kWebCryptoCipherEncrypt } = library.internalBinding("crypto/aes-variants");
const { digestNamed, requireDigest } = library.internalBinding("crypto/digests");
const { Job } = library.internalBinding("crypto/jobs");
const { readKey } = library.internalBinding("crypto/key-documents");
const { PADDING } = library.internalBinding("crypto/rsa-keys");
const { fillRandomly } = library.internalBinding("cryptography/random");
const { privatePower, publicPower, rsaSize } = library.internalBinding("cryptography/rsa");
const { filled, openedOaep, sealedOaep, unfilled, unfilledOrOther } =
  library.internalBinding("cryptography/rsa-padding");

const refused = (number, reason) => opensslFailure(number, "rsa routines", reason, "RSA_");
const tooLarge = () => refused("0200006E", "data too large for key size");
const wrongPadding = () => opensslFailure("1C8000A5", "Provider routines", "illegal or unsupported padding mode");

function requireRsa({ type }) {
  if (type === "rsa-pss")
    throw opensslFailure("1C8000B2", "Provider routines", "operation not supported for this keytype");
  if (type !== "rsa") throw notForKeys();
}

/** By the padding, what makes `message` as long as the modulus; `isPublic` tells which part of the key comes next. */
function sealed(message, size, padding, { hashes, label }, isPublic) {
  if (padding === PADDING.none) {
    if (message.length > size) throw tooLarge();
    if (message.length < size) throw refused("0200007A", "data too small for key size");
    return message;
  }
  if (padding === PADDING.oaep && !isPublic) throw wrongPadding();
  if (padding !== PADDING.oaep && padding !== PADDING.pkcs1) throw refused("02000076", "unknown padding type");
  const block =
    padding === PADDING.oaep
      ? sealedOaep(hashes, message, label, size, fillRandomly)
      : filled(isPublic ? 2 : 1, message, size, fillRandomly);
  if (block === undefined) throw tooLarge();
  return block;
}

function opened(block, sealedBytes, pair, padding, { hashes, label }, isPublic) {
  if (padding === PADDING.none) return block;
  if (padding === PADDING.oaep && !isPublic) {
    const message = openedOaep(hashes, block, label);
    if (message === undefined) throw refused("02000079", "oaep decoding error");
    return message;
  }
  if (padding !== PADDING.pkcs1)
    throw padding === PADDING.oaep ? wrongPadding() : refused("02000076", "unknown padding type");
  // Who sends a wrong message must not learn that it was one.
  if (!isPublic) return unfilledOrOther(digestNamed("sha256").make, pair.numbers, block, sealedBytes);
  const message = unfilled(1, block);
  if (message === undefined) throw refused("0200008A", "invalid padding");
  return message;
}

function encrypt(pair, message, padding, options, isPublic) {
  requireRsa(pair);
  const block = sealed(message, rsaSize(pair.numbers), padding, options, isPublic);
  const bytes = (isPublic ? publicPower : privatePower)(pair.numbers, block);
  if (bytes === undefined) throw refused("02000084", "data too large for modulus");
  return bytes;
}

function decrypt(pair, bytes, padding, options, isPublic) {
  requireRsa(pair);
  if (bytes.length > rsaSize(pair.numbers)) throw refused("0200006C", "data greater than mod len");
  const block = (isPublic ? publicPower : privatePower)(pair.numbers, bytes);
  if (block === undefined) throw refused("02000084", "data too large for modulus");
  return opened(block, bytes, pair, padding, options, isPublic);
}

function oaepOptions(digest, label, maskDigest = digest) {
  return {
    hashes: { make: digest.make, makeMask: maskDigest.make },
    label: label === undefined ? new Uint8Array(0) : bytesOf(label),
  };
}

function givenDigest(name) {
  const digest = digestNamed(name);
  if (digest === undefined) throw failure(new Error("Invalid digest used"), "ERR_OSSL_EVP_INVALID_DIGEST");
  return digest;
}

/** One of Node's four functions. */
const keyFunction =
  (turn, isPublic) =>
  (...given) => {
    const [message, padding, hash, label, maskHash] = given.slice(5);
    const digest = givenDigest(hash ?? "sha1");
    const options = oaepOptions(digest, label, maskHash === undefined ? undefined : givenDigest(maskHash));
    const pair = readKey(given, !isPublic);
    const bytes = turn(pair, new Uint8Array(bytesOf(message)), padding, options, isPublic);
    return requireBuiltin("buffer").Buffer.from(bytes.buffer);
  };

/** `crypto.subtle.encrypt` and `decrypt` with RSA-OAEP. */
class RSACipherJob extends Job {
  constructor(mode, use, handle, data, _variant, hash, label) {
    const options = oaepOptions(requireDigest(hash), label);
    const encrypts = use === kWebCryptoCipherEncrypt;
    super(mode, () => {
      const turn = encrypts ? encrypt : decrypt;
      return turn(handle.pair, new Uint8Array(bytesOf(data)), PADDING.oaep, options, encrypts).buffer;
    });
  }
}

module.exports = {
  RSACipherJob,
  privateDecrypt: keyFunction(decrypt, false),
  privateEncrypt: keyFunction(encrypt, false),
  publicDecrypt: keyFunction(decrypt, true),
  publicEncrypt: keyFunction(encrypt, true),
};
