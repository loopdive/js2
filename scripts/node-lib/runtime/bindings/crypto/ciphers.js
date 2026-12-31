// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** `CipherBase` of Node's C++ (`src/crypto/crypto_cipher.cc`). */
const { library } = requireBuiltin;
const { bytesOf, encoded, failure, opensslFailure } = library.internalBinding("crypto/bytes");
const { cipherNamed } = library.internalBinding("crypto/cipher-list");
const { MOST_BYTES, messageFor, unsupportedState } = library.internalBinding("crypto/cipher-messages");

const NO_TAG_LENGTH = -1;
const invalidTag = (text) => failure(new TypeError(text), "ERR_CRYPTO_INVALID_AUTH_TAG");
const invalidTagLength = (length) => invalidTag(`Invalid authentication tag length: ${length}`);

const ENDS = {
  length: () => opensslFailure("1C80006B", "Provider routines", "wrong final block length"),
  filling: () => opensslFailure("1C800064", "Provider routines", "bad decrypt"),
};

/** A tag that is short leaves more to chance; Node takes one where its length was not said before, and warns once. */
let hasWarned = false;
function warnOfShortTag() {
  if (hasWarned) return;
  hasWarned = true;
  const text =
    "Using AES-GCM authentication tags of less than 128 bits without specifying the authTagLength option when " +
    "initializing decryption is deprecated.";
  requireBuiltin("internal/process/warning").emitWarning(text, "DeprecationWarning", "DEP0182");
}

/** The length of the tag where the caller asked for `given`. */
function checkedTagLength(name, { kind, isTag, tagLength }, given) {
  if (given === NO_TAG_LENGTH) {
    if (kind === "gcm" || tagLength !== undefined) return tagLength ?? NO_TAG_LENGTH;
    throw invalidTag(`authTagLength required for ${name}`);
  }
  if (!isTag(given)) throw invalidTagLength(given);
  return given;
}

function checkOptions(name, options) {
  for (const [option, value] of Object.entries(options))
    if (value !== undefined) {
      const text = `${name} does not support the ${option} option`;
      throw failure(new Error(text), "ERR_CRYPTO_UNSUPPORTED_OPERATION");
    }
}

class CipherBase {
  #cipher;
  #encrypts;
  /** Undefined once it is finished. */
  #message;
  #tagLength;
  /** What the caller gave, or what the message turned out to have. */
  #tag;

  constructor(encrypts, name, key, iv, tagLength, ctsMode, xtsStandard) {
    const cipher = cipherNamed(name);
    if (cipher === undefined) throw failure(new Error("Unknown cipher"), "ERR_CRYPTO_UNKNOWN_CIPHER");
    const start = new Uint8Array(iv === null ? 0 : bytesOf(iv));
    if (!cipher.isStart(start.length))
      throw failure(new TypeError("Invalid initialization vector"), "ERR_CRYPTO_INVALID_IV");
    checkOptions(name, { ctsMode, xtsStandard });
    this.#cipher = cipher;
    this.#encrypts = encrypts;
    this.#tagLength = cipher.isTag ? checkedTagLength(name, cipher, tagLength) : NO_TAG_LENGTH;
    const secret = new Uint8Array(bytesOf(key));
    if (secret.length !== cipher.keyLength)
      throw failure(new RangeError("Invalid key length"), "ERR_CRYPTO_INVALID_KEYLEN");
    this.#message = messageFor(cipher, secret, encrypts, start, this.#tagLength);
  }
  update(data, encoding) {
    const { blockSize = 1 } = this.#cipher;
    const bytes = bytesOf(data, encoding);
    if (this.#message === undefined || bytes.length + blockSize > MOST_BYTES) throw unsupportedState();
    return encoded(this.#message.update(bytes, this.#tag));
  }
  final() {
    const message = this.#message;
    if (message === undefined) throw failure(new Error("Invalid state"), "ERR_CRYPTO_INVALID_STATE");
    try {
      const rest = message.finish();
      if (typeof rest === "string") throw ENDS[rest]();
      if (this.#cipher.isTag && !this.#seal()) throw new Error("Unsupported state or unable to authenticate data");
      return encoded(rest);
    } finally {
      this.#message = undefined;
    }
  }
  /** Makes the tag, or tells whether the one that was given is right. */
  #seal() {
    if (!this.#encrypts) return this.#message.isProven(this.#tag);
    this.#tag = this.#message.tag()?.slice(0, this.#tagLength === NO_TAG_LENGTH ? 16 : this.#tagLength);
    return this.#tag !== undefined;
  }
  setAutoPadding(pads) {
    this.#message?.setPadding(pads);
    return this.#message !== undefined;
  }
  getAuthTag() {
    if (this.#message === undefined && this.#encrypts && this.#tag !== undefined) return encoded(this.#tag.slice());
  }
  setAuthTag(tag) {
    const { kind, isTag } = this.#cipher;
    if (this.#message === undefined || !isTag || this.#encrypts || this.#tag !== undefined) return false;
    const { length } = bytesOf(tag);
    const isOpen = this.#tagLength === NO_TAG_LENGTH;
    if (isOpen ? !isTag(length) : length !== this.#tagLength) throw invalidTagLength(length);
    if (kind === "gcm" && isOpen && length < 16) warnOfShortTag();
    this.#tagLength = length;
    this.#tag = new Uint8Array(bytesOf(tag));
    return true;
  }
  setAAD(data, plaintextLength) {
    if (this.#message === undefined || !this.#cipher.isTag) return false;
    return this.#message.addData(bytesOf(data), plaintextLength);
  }
}

module.exports = { CipherBase };
