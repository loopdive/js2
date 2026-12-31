// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** `CipherBase` of Node's C++ (`src/crypto/crypto_cipher.cc`). */
const { library } = requireBuiltin;
const { bytesOf, encoded, failure, opensslFailure } = library.internalBinding("crypto/bytes");
const { beginCipher, blockCipher } = library.internalBinding("crypto/cipher-kinds");
const { cipherNamed } = library.internalBinding("crypto/cipher-list");
const { Message } = library.internalBinding("cryptography/cipher-modes");
const { equalBytes } = library.internalBinding("cryptography/equal-bytes");
const wrapping = library.internalBinding("cryptography/key-wrap");

const NO_TAG_LENGTH = -1;
/** OpenSSL counts bytes in an `int`. */
const MOST_BYTES = 2 ** 31 - 1;
const nothing = () => new Uint8Array(0);
const unsupportedState = () => new Error("Trying to add data in unsupported state");
const invalidTag = (text) => failure(new TypeError(text), "ERR_CRYPTO_INVALID_AUTH_TAG");
const invalidTagLength = (length) => invalidTag(`Invalid authentication tag length: ${length}`);

const ENDS = {
  length: () => opensslFailure("1C80006B", "Provider routines", "wrong final block length"),
  filling: () => opensslFailure("1C800064", "Provider routines", "bad decrypt"),
};

/** Turns a key, or undefined where it has no length or no content that this takes. */
function turnKey({ kind, family }, key, encrypts, start, bytes) {
  const { length } = bytes;
  const isHalves = length % 8 === 0;
  const cipher = blockCipher(family, key);
  if (kind === "wrap-pad") {
    if (encrypts) return length > 0 ? wrapping.wrapFilledKey(cipher, bytes, start) : undefined;
    return isHalves && length >= 16 ? wrapping.unwrapFilledKey(cipher, bytes, start) : undefined;
  }
  if (!isHalves || length < (encrypts ? 16 : 24)) return undefined;
  return encrypts ? wrapping.wrapKey(cipher, bytes, start) : wrapping.unwrapKey(cipher, bytes, start);
}

/** A key as the whole message. */
class WrappedKey {
  #turn;
  #isDone = false;
  constructor(turn) {
    this.#turn = turn;
  }
  setPadding() {}
  update(bytes) {
    const turned = this.#isDone ? undefined : this.#turn(bytes);
    if (turned === undefined) throw unsupportedState();
    this.#isDone = true;
    return turned;
  }
  finish() {
    if (!this.#isDone) throw new Error("Unsupported state");
    return nothing();
  }
}

/** The longest message that CCM can tell the length of beside a start of `startLength` bytes. */
const mostBytes = (startLength) => Math.min(MOST_BYTES, 2 ** (8 * (15 - startLength)) - 1);

/** A message in CCM: it comes at once, and its length before the data. */
class CcmMessage {
  #begin;
  #most;
  #length;
  #sealing;
  #isDone = false;
  /** `begin` makes the cipher for a message of a length. */
  constructor(begin, startLength) {
    this.#begin = begin;
    this.#most = mostBytes(startLength);
  }
  #check(length) {
    if (length > this.#most) throw failure(new RangeError("Invalid message length"), "ERR_CRYPTO_INVALID_MESSAGELEN");
  }
  setPadding() {}
  addData(bytes, length) {
    if (length < 0) {
      const text = "options.plaintextLength required for CCM mode with AAD";
      throw failure(new TypeError(text), "ERR_MISSING_ARGS");
    }
    this.#check(length);
    if (this.#isDone) return false;
    this.#length = length;
    this.#sealing = this.#begin(length);
    this.#sealing.addData(bytes);
    return true;
  }
  update(bytes) {
    this.#check(bytes.length);
    if (this.#isDone || bytes.length !== (this.#length ?? bytes.length)) throw unsupportedState();
    this.#isDone = true;
    this.#sealing ??= this.#begin(bytes.length);
    const turned = new Uint8Array(bytes);
    this.#sealing.turn(turned);
    return turned;
  }
  finish() {
    return nothing();
  }
  /** Undefined where the message did not come. */
  tag(encrypts) {
    const isWhole = this.#isDone || (encrypts && (this.#length ?? 0) === 0);
    return isWhole ? (this.#sealing ?? this.#begin(0)).tag() : undefined;
  }
}

/** Any other message with a tag. */
class SealedMessage extends Message {
  #sealing;
  /** Whether what is only proven has to come before the message. */
  #isDataFirst;
  #hasBegun = false;
  constructor(sealing, encrypts) {
    super(sealing, encrypts);
    this.#sealing = sealing;
    this.#isDataFirst = sealing.unit === 1;
  }
  addData(bytes) {
    if (this.#isDataFirst && this.#hasBegun) return false;
    this.#sealing.addData(bytes);
    return true;
  }
  update(bytes) {
    this.#hasBegun ||= bytes.length > 0;
    return super.update(bytes);
  }
  tag() {
    return this.#sealing.tag();
  }
}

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

function messageFor(cipher, key, encrypts, start, tagLength) {
  const { kind, isTag } = cipher;
  if (cipher.mode === "wrap") return new WrappedKey((bytes) => turnKey(cipher, key, encrypts, start, bytes));
  const begin = (length) => beginCipher(cipher, key, encrypts, start, tagLength, length);
  if (kind === "ccm") return new CcmMessage(begin, start.length);
  return isTag ? new SealedMessage(begin(), encrypts) : new Message(begin(), encrypts);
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
    const start = iv === null ? nothing() : new Uint8Array(bytesOf(iv));
    if (!cipher.isStart(start.length))
      throw failure(new TypeError("Invalid initialization vector"), "ERR_CRYPTO_INVALID_IV");
    checkOptions(name, { ctsMode, xtsStandard });
    this.#cipher = cipher;
    this.#encrypts = encrypts;
    this.#tagLength = cipher.isTag ? checkedTagLength(name, cipher, tagLength) : NO_TAG_LENGTH;
    const secret = bytesOf(key);
    if (secret.length !== cipher.keyLength)
      throw failure(new RangeError("Invalid key length"), "ERR_CRYPTO_INVALID_KEYLEN");
    this.#message = messageFor(cipher, secret, encrypts, start, this.#tagLength);
  }
  update(data, encoding) {
    const { kind, blockSize = 1 } = this.#cipher;
    const bytes = bytesOf(data, encoding);
    if (this.#message === undefined || bytes.length + blockSize > MOST_BYTES) throw unsupportedState();
    const turned = this.#message.update(bytes);
    // Only CCM knows this early that a message is not the one that was sealed.
    const isForged = kind === "ccm" && !this.#encrypts && !this.#isProven();
    return encoded(isForged ? nothing() : turned);
  }
  #isProven() {
    const tag = this.#message.tag(false);
    return this.#tag !== undefined && tag !== undefined && equalBytes(tag.slice(0, this.#tag.length), this.#tag);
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
    if (!this.#encrypts) return this.#isProven();
    const length = this.#tagLength === NO_TAG_LENGTH ? 16 : this.#tagLength;
    this.#tag = length === 0 ? undefined : this.#message.tag(true)?.slice(0, length);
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

module.exports = { CipherBase, turnKey };
