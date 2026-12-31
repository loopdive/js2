// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The modes of NIST SP 800-38A over a cipher of blocks, and what cuts a message into blocks and fills the last. */
import type { BlockCipher } from "./aes.js";

/** Turns bytes in place. */
export interface Mode {
  /** It takes a multiple of this many bytes at a time. */
  readonly unit: number;
  /** Whether a message is filled up to a multiple of `unit`. */
  readonly pads: boolean;
  turn(bytes: Uint8Array): void;
  /** Takes an end shorter than `unit`, where the mode knows what to do with one. */
  turnLast?(rest: Uint8Array): void;
}

/** A mode with a tag, which proves the message and what goes with it. First comes what is only proven. */
export interface Sealing extends Mode {
  addData(bytes: Uint8Array): void;
  /** Of 16 bytes or, where the mode was made for fewer, of those. */
  tag(): Uint8Array<ArrayBuffer>;
}

function xorInto(target: Uint8Array, at: number, other: Uint8Array): void {
  for (let index = 0; index < other.length; index++) target[at + index] = target[at + index]! ^ other[index]!;
}

/** ECB: each block by itself. */
export class CodeBook implements Mode {
  readonly unit: number;
  readonly pads = true;
  readonly #cipher: BlockCipher;
  readonly #encrypts: boolean;

  constructor(cipher: BlockCipher, encrypts: boolean) {
    this.unit = cipher.size;
    this.#cipher = cipher;
    this.#encrypts = encrypts;
  }
  turn(bytes: Uint8Array): void {
    for (let at = 0; at < bytes.length; at += this.unit)
      if (this.#encrypts) this.#cipher.encrypt(bytes, bytes, at);
      else this.#cipher.decrypt(bytes, bytes, at);
  }
}

/** CBC: each block goes into the next. */
export class Chain implements Mode {
  readonly unit: number;
  readonly pads = true;
  readonly #cipher: BlockCipher;
  readonly #encrypts: boolean;
  readonly #before: Uint8Array;

  constructor(cipher: BlockCipher, encrypts: boolean, start: Uint8Array) {
    this.unit = cipher.size;
    this.#cipher = cipher;
    this.#encrypts = encrypts;
    this.#before = new Uint8Array(start);
  }
  turn(bytes: Uint8Array): void {
    for (let at = 0; at < bytes.length; at += this.unit) {
      if (this.#encrypts) {
        xorInto(bytes, at, this.#before);
        this.#cipher.encrypt(bytes, bytes, at);
        this.#before.set(bytes.subarray(at, at + this.unit));
        continue;
      }
      const code = new Uint8Array(bytes.subarray(at, at + this.unit));
      this.#cipher.decrypt(bytes, bytes, at);
      xorInto(bytes, at, this.#before);
      this.#before.set(code);
    }
  }
}

/** Adds one to the number that the last `bits` of `counter` are. */
export function countUp(counter: Uint8Array, bits = 8 * counter.length): void {
  let at = counter.length - 1;
  let left = bits;
  for (; left >= 8; left -= 8, at--) {
    counter[at] = counter[at]! + 1;
    if (counter[at] !== 0) return;
  }
  if (left === 0) return;
  const mask = (1 << left) - 1;
  counter[at] = (counter[at]! & ~mask) | ((counter[at]! + 1) & mask);
}

/** CTR: the message with the encrypted numbers from `counter` on, of which the last `bits` count. */
export class Counter implements Mode {
  readonly unit = 1;
  readonly pads = false;
  readonly #cipher: BlockCipher;
  readonly #counter: Uint8Array;
  readonly #bits: number;
  readonly #stream: Uint8Array;
  #used: number;

  constructor(cipher: BlockCipher, counter: Uint8Array, bits = 8 * counter.length) {
    this.#cipher = cipher;
    this.#stream = new Uint8Array(cipher.size);
    this.#used = cipher.size;
    this.#counter = new Uint8Array(counter);
    this.#bits = bits;
  }
  turn(bytes: Uint8Array): void {
    for (let at = 0; at < bytes.length; at++) {
      if (this.#used === this.#stream.length) {
        this.#cipher.encrypt(this.#counter, this.#stream, 0);
        countUp(this.#counter, this.#bits);
        this.#used = 0;
      }
      bytes[at] = bytes[at]! ^ this.#stream[this.#used++]!;
    }
  }
}

/** What goes back into the cipher: the stream itself (OFB), or the message in blocks (CFB) or bytes (CFB8). */
export type Feedback = "stream" | "block" | "byte";

export class FeedbackMode implements Mode {
  readonly unit = 1;
  readonly pads = false;
  readonly #cipher: BlockCipher;
  readonly #encrypts: boolean;
  readonly #feedback: Feedback;
  readonly #register: Uint8Array;
  readonly #stream: Uint8Array;
  #used = 0;

  constructor(cipher: BlockCipher, encrypts: boolean, start: Uint8Array, feedback: Feedback) {
    this.#cipher = cipher;
    this.#stream = new Uint8Array(cipher.size);
    this.#encrypts = encrypts;
    this.#feedback = feedback;
    this.#register = new Uint8Array(start);
  }
  turn(bytes: Uint8Array): void {
    const [register, stream] = [this.#register, this.#stream];
    for (let at = 0; at < bytes.length; at++) {
      if (this.#used === 0) this.#cipher.encrypt(register, stream, 0);
      const [given, key] = [bytes[at]!, stream[this.#used]!];
      bytes[at] = given ^ key;
      const code = this.#encrypts ? bytes[at]! : given;
      if (this.#feedback === "byte") {
        register.copyWithin(0, 1);
        register[register.length - 1] = code;
        continue;
      }
      register[this.#used] = this.#feedback === "stream" ? key : code;
      this.#used = (this.#used + 1) % stream.length;
    }
  }
}

/** Cuts a message for a mode; the last block is filled as PKCS #7 says, or has to be whole. */
export class Message {
  readonly #mode: Mode;
  readonly #encrypts: boolean;
  #pads: boolean;
  #pending = new Uint8Array(0);

  constructor(mode: Mode, encrypts: boolean) {
    this.#mode = mode;
    this.#encrypts = encrypts;
    this.#pads = mode.pads;
  }
  /** Whether the last block is filled, and taken off again. */
  setPadding(pads: boolean): void {
    this.#pads = pads && this.#mode.pads;
  }
  update(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
    const { unit } = this.#mode;
    const all = new Uint8Array(this.#pending.length + bytes.length);
    all.set(this.#pending);
    all.set(bytes, this.#pending.length);
    // On the way back the last whole block may be the one that was filled.
    const waits = this.#pads && !this.#encrypts && all.length > 0 ? 1 : 0;
    const whole = Math.floor((all.length - waits) / unit) * unit;
    this.#pending = all.slice(whole);
    const turned = this.#pending.length === 0 ? all : all.slice(0, whole);
    this.#mode.turn(turned);
    return turned;
  }
  /** What is left, or why it is no end: a message of the wrong length, or one that was not filled like that. */
  finish(): Uint8Array<ArrayBuffer> | "length" | "filling" {
    const [rest, mode] = [this.#pending, this.#mode];
    if (!this.#pads) {
      if (rest.length > 0 && mode.turnLast === undefined) return "length";
      if (rest.length > 0) mode.turnLast!(rest);
      return rest;
    }
    const { unit } = mode;
    if (this.#encrypts) {
      const last = new Uint8Array(unit).fill(unit - rest.length);
      last.set(rest);
      mode.turn(last);
      return last;
    }
    if (rest.length !== unit) return "length";
    mode.turn(rest);
    const count = rest[unit - 1]!;
    const isFilled = count > 0 && count <= unit && rest.subarray(unit - count).every((byte) => byte === count);
    return isFilled ? rest.slice(0, unit - count) : "filling";
  }
}
