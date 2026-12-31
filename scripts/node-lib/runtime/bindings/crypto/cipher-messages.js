// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** The messages behind `CipherBase`: what may come when, and what that ends in. */
const { library } = requireBuiltin;
const { failure } = library.internalBinding("crypto/bytes");
const { beginCipher, blockCipher } = library.internalBinding("crypto/cipher-kinds");
const { Message } = library.internalBinding("cryptography/cipher-modes");
const { equalBytes } = library.internalBinding("cryptography/equal-bytes");
const wrapping = library.internalBinding("cryptography/key-wrap");

/** OpenSSL counts bytes in an `int`. */
const MOST_BYTES = 2 ** 31 - 1;
const nothing = () => new Uint8Array(0);
const unsupportedState = () => new Error("Trying to add data in unsupported state");
/** Whether `sealing` makes `tag`, which may be only the beginning of what it makes. */
const makesTag = (sealing, tag) => tag !== undefined && equalBytes(sealing.tag().slice(0, tag.length), tag);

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
    const turn = bytes.length === 0 ? nothing : this.#turn;
    const turned = this.#isDone ? undefined : turn(bytes);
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

/** A message in CCM: it comes at once, its length before the data, and its tag before both on the way back. */
class CcmMessage {
  #begin;
  #encrypts;
  #most;
  #length;
  #sealing;
  /** Whether the message came, and as it was announced and sealed; undefined before. */
  #isRight;
  /** `begin` makes the cipher for a message of a length. */
  constructor(begin, encrypts, startLength) {
    this.#begin = begin;
    this.#encrypts = encrypts;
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
    if (this.#isRight !== undefined) return false;
    this.#length = length;
    this.#sealing = this.#begin(length);
    this.#sealing.addData(bytes);
    return true;
  }
  update(bytes, tag) {
    this.#check(bytes.length);
    if (this.#isRight !== undefined) {
      if (this.#encrypts && bytes.length === 0) return nothing();
      if (this.#encrypts) this.#isRight = false;
      throw unsupportedState();
    }
    this.#isRight = bytes.length === (this.#length ?? bytes.length);
    if (!this.#isRight && this.#encrypts) throw unsupportedState();
    if (!this.#isRight) return nothing();
    this.#sealing ??= this.#begin(bytes.length);
    const turned = new Uint8Array(bytes);
    this.#sealing.turn(turned);
    if (this.#encrypts) return turned;
    this.#isRight = makesTag(this.#sealing, tag);
    return this.#isRight ? turned : nothing();
  }
  finish() {
    return nothing();
  }
  isProven() {
    return this.#isRight === true;
  }
  /** Undefined where the message is not the one that was announced. */
  tag() {
    const isWhole = this.#isRight ?? (this.#length ?? 0) === 0;
    return isWhole ? (this.#sealing ?? this.#begin(0)).tag() : undefined;
  }
}

/** Any other message with a tag. */
class SealedMessage extends Message {
  #sealing;
  #hasBegun = false;
  constructor(sealing, encrypts) {
    super(sealing, encrypts);
    this.#sealing = sealing;
  }
  addData(bytes) {
    if (this.#sealing.isDataFirst && this.#hasBegun && bytes.length > 0) return false;
    this.#sealing.addData(bytes);
    return true;
  }
  update(bytes) {
    this.#hasBegun ||= bytes.length > 0;
    return super.update(bytes);
  }
  isProven(tag) {
    return makesTag(this.#sealing, tag);
  }
  tag() {
    return this.#sealing.tag();
  }
}

/** `key` and `start` have the lengths that `cipher` asks for, and nobody else changes them. */
function messageFor(cipher, key, encrypts, start, tagLength) {
  const { kind, isTag } = cipher;
  if (cipher.mode === "wrap") return new WrappedKey((bytes) => turnKey(cipher, key, encrypts, start, bytes));
  const begin = (length) => beginCipher(cipher, key, encrypts, start, tagLength, length);
  if (kind === "ccm") return new CcmMessage(begin, encrypts, start.length);
  return isTag ? new SealedMessage(begin(), encrypts) : new Message(begin(), encrypts);
}

module.exports = { MOST_BYTES, messageFor, turnKey, unsupportedState };
