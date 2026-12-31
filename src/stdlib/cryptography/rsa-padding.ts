// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What RSA does to a message before it is a number, and after (RFC 8017): the older filling, PSS and OAEP. */
import type { MakeHasher } from "./block-hasher.js";
import { xorInto } from "./blocks.js";
import { equalBytes } from "./equal-bytes.js";
import { Hmac, hashOf } from "./hmac.js";
import { bytesOfNumber, bytesOfText, numberOfBytes } from "./number-bytes.js";
import type { Fill } from "./random.js";
import type { RsaPrivate } from "./rsa.js";

/** Bytes that hide others, made of `seed`. */
function mask(make: MakeHasher, seed: Uint8Array, length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  const counter = new Uint8Array(4);
  const view = new DataView(counter.buffer);
  for (let at = 0, count = 0; at < length; count++) {
    view.setUint32(0, count);
    const hasher = make();
    hasher.update(seed);
    hasher.update(counter);
    const hash = hasher.finish().subarray(0, length - at);
    bytes.set(hash, at);
    at += hash.length;
  }
  return bytes;
}

/** `kind` 1 fills with ones, for signatures; 2 with random bytes that are not zero. Undefined where it is too long. */
export function filled(kind: 1 | 2, message: Uint8Array, size: number, fill: Fill): Uint8Array | undefined {
  const end = size - message.length - 1;
  if (end < 10) return undefined;
  const block = new Uint8Array(size).fill(0xff, 2, end);
  block[1] = kind;
  if (kind === 2) for (let at = 2; at < end; at++) while (fill(block.subarray(at, at + 1))[0] === 0);
  block.set(message, end + 1);
  return block;
}

/** The message in `block`, or undefined. */
export function unfilled(kind: 1 | 2, block: Uint8Array): Uint8Array | undefined {
  const end = block.indexOf(0, 2);
  if (block[0] !== 0 || block[1] !== kind || end < 10) return undefined;
  if (kind === 1 && block.subarray(2, end).some((byte) => byte !== 0xff)) return undefined;
  return block.slice(end + 1);
}

/** `count` bytes that only who knows `key` can tell from random ones. */
function derived(make: MakeHasher, key: Uint8Array, label: string, count: number): Uint8Array {
  const bytes = new Uint8Array(count);
  const letters = bytesOfText(label);
  for (let at = 0, round = 0; at < count; round++) {
    const code = Hmac.of(make, key);
    code.update(Uint8Array.of(round >> 8, round));
    code.update(letters);
    code.update(Uint8Array.of(count >> 5, count << 3));
    const part = code.finish().subarray(0, count - at);
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

/**
 * The message in `block`, or for a wrong one another message, always the same for the same `sealed`. It is the one that
 * OpenSSL answers, so that nobody learns from the answer whether the block was right.
 */
export function unfilledOrOther(make: MakeHasher, key: RsaPrivate, block: Uint8Array, sealed: Uint8Array): Uint8Array {
  const size = block.length;
  const code = Hmac.of(make, hashOf(make, bytesOfNumber(key.d, size)));
  code.update(bytesOfNumber(numberOfBytes(sealed), size));
  const secret = code.finish();
  const longest = size - 10;
  const lengths = derived(make, secret, "length", 256);
  const other = derived(make, secret, "message", size);
  const bits = (1 << (32 - Math.clz32(longest))) - 1;
  let length = 0;
  for (let at = 0; at < lengths.length; at += 2) {
    const candidate = ((lengths[at]! << 8) | lengths[at + 1]!) & bits;
    if (candidate < longest) length = candidate;
  }
  return unfilled(2, block) ?? other.slice(size - length);
}

interface MaskHashes {
  /** Of the message. */
  readonly make: MakeHasher;
  readonly makeMask: MakeHasher;
}

const hashWithSalt = (make: MakeHasher, hash: Uint8Array, salt: Uint8Array): Uint8Array => {
  const hasher = make();
  hasher.update(new Uint8Array(8));
  hasher.update(hash);
  hasher.update(salt);
  return hasher.finish();
};

/** The longest salt for a modulus of `bits`. */
export const longestSalt = (bits: number, hashSize: number): number => Math.ceil((bits - 1) / 8) - hashSize - 2;

/** Undefined where hash and salt are too long for a modulus of `bits`. */
export function sealedPss(
  { make, makeMask }: MaskHashes,
  hash: Uint8Array,
  salt: Uint8Array,
  bits: number,
): Uint8Array | undefined {
  const size = Math.ceil((bits - 1) / 8);
  const end = size - hash.length - 1;
  const start = end - salt.length - 1;
  if (start < 0) return undefined;
  const block = new Uint8Array(size);
  block[start] = 1;
  block.set(salt, start + 1);
  const code = hashWithSalt(make, hash, salt);
  xorInto(block, 0, mask(makeMask, code, end));
  block[0]! &= 0xff >> (8 * size - bits + 1);
  block.set(code, end);
  block[size - 1] = 0xbc;
  return block;
}

/** Whether `block` seals `hash`, with a salt of `saltLength` bytes or, without one, of any length. */
export function opensPss(
  { make, makeMask }: MaskHashes,
  hash: Uint8Array,
  block: Uint8Array,
  bits: number,
  saltLength?: number,
): boolean {
  const size = Math.ceil((bits - 1) / 8);
  const end = size - hash.length - 1;
  // A modulus of one bit more than whole bytes leaves the first byte empty.
  const [front, body] = [block.subarray(0, block.length - size), block.subarray(block.length - size)];
  const unused = 8 * size - bits + 1;
  if (end < 1 || front.some((byte) => byte !== 0) || body[size - 1] !== 0xbc || body[0]! >> (8 - unused) !== 0)
    return false;
  const code = body.subarray(end, size - 1);
  const data = body.slice(0, end);
  xorInto(data, 0, mask(makeMask, code, end));
  data[0]! &= 0xff >> unused;
  const start = data.findIndex((byte) => byte !== 0);
  if (start < 0 || data[start] !== 1) return false;
  const salt = data.subarray(start + 1);
  if (saltLength !== undefined && salt.length !== saltLength) return false;
  return equalBytes(hashWithSalt(make, hash, salt), code);
}

/** Undefined where the message is too long. */
export function sealedOaep(
  { make, makeMask }: MaskHashes,
  message: Uint8Array,
  label: Uint8Array,
  size: number,
  fill: Fill,
): Uint8Array | undefined {
  const name = hashOf(make, label);
  const start = 1 + name.length;
  if (message.length > size - 2 * start) return undefined;
  const block = new Uint8Array(size);
  block.set(name, start);
  block[size - message.length - 1] = 1;
  block.set(message, size - message.length);
  const [seed, data] = [block.subarray(1, start), block.subarray(start)];
  fill(seed);
  xorInto(data, 0, mask(makeMask, seed, data.length));
  xorInto(seed, 0, mask(makeMask, data, seed.length));
  return block;
}

/** The message, or undefined; every reason for that takes the same steps. */
export function openedOaep(
  { make, makeMask }: MaskHashes,
  sealed: Uint8Array,
  label: Uint8Array,
): Uint8Array | undefined {
  const name = hashOf(make, label);
  const start = 1 + name.length;
  if (sealed.length < 2 * start) return undefined;
  const block = sealed.slice();
  const [seed, data] = [block.subarray(1, start), block.subarray(start)];
  xorInto(seed, 0, mask(makeMask, data, seed.length));
  xorInto(data, 0, mask(makeMask, seed, data.length));
  let [end, wrong] = [0, block[0]!];
  for (let at = 0; at < name.length; at++) wrong |= data[at]! ^ name[at]!;
  for (let at = name.length; at < data.length; at++) {
    const isSearched = end === 0;
    if (isSearched && data[at] === 1) end = at + 1;
    else if (isSearched) wrong |= data[at]!;
  }
  return wrong === 0 && end > 0 ? data.slice(end) : undefined;
}
