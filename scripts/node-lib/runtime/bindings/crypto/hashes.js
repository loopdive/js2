// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** `Hash` and `Hmac` of Node's C++ (`src/crypto/crypto_hash.cc`, `crypto_hmac.cc`). */
const { digestNamed, requireDigest } = requireBuiltin.library.internalBinding("crypto/digests");
const { bytesOf, encoded, failure } = requireBuiltin.library.internalBinding("crypto/bytes");
const { Hmac: Code } = requireBuiltin.library.internalBinding("digests/hmac");

const isLengthOf = ({ make, isExtendable }, length) => length === undefined || isExtendable || length === make().size;

function invalidLength() {
  const text = "error:030000B2:digital envelope routines::not XOF or invalid length";
  const parts = { library: "digital envelope routines", reason: "not XOF or invalid length" };
  return failure(Object.assign(new Error(text), parts), "ERR_OSSL_EVP_NOT_XOF_OR_INVALID_LENGTH");
}

/** What both have: a text or bytes go in, one hash comes out, however often it is asked for. */
class Hashing {
  #hasher;
  #length;
  #hash;
  /** For the classes below this one. */
  begin(hasher, length) {
    this.#hasher = hasher;
    this.#length = length;
  }
  copyHasher() {
    return this.#hasher.copy();
  }
  update(data, encoding) {
    this.#hasher.update(bytesOf(data, encoding));
    return true;
  }
  digest(encoding) {
    this.#hash ??= this.#hasher.finish(this.#length);
    return encoded(this.#hash.slice(), encoding);
  }
}

class Hash extends Hashing {
  #digest;
  /** `source` is the name of a hash function, or a hash to go on with. */
  constructor(source, length, _id, _cache, ...names) {
    super();
    if (names.length > 0) LACKING.cSHAKE();
    const isCopy = source instanceof Hash;
    this.#digest = isCopy ? source.#digest : digestNamed(source);
    if (this.#digest === undefined) throw new Error("Digest method not supported");
    if (!isLengthOf(this.#digest, length)) throw invalidLength();
    this.begin(isCopy ? source.copyHasher() : this.#digest.make(), length);
  }
}
const LACKING = {};
absent(LACKING, ["cSHAKE"]);

class Hmac extends Hashing {
  init(name, key) {
    const { make, isExtendable } = requireDigest(name);
    if (isExtendable) throw new Error("error:00000000:lib(0)::reason(0)");
    this.begin(Code.of(make, bytesOf(key)));
  }
}

function oneShotDigest(name, _id, _cache, input, encoding, _encodingId, length, ...names) {
  const digest = digestNamed(name);
  if (digest === undefined) throw new Error(`Digest method ${name} is not supported`);
  if (!isLengthOf(digest, length))
    throw new Error(`Output length ${length} is invalid for ${name}, which does not support XOF`);
  const hash = new Hash(name, length, undefined, undefined, ...names);
  hash.update(input);
  return hash.digest(encoding);
}

module.exports = { Hash, Hmac, oneShotDigest };
