// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9387) Random bytes of the host's secure generator. */

import { bitsOf, numberOfBytes } from "./number-bytes.js";

/** `RANDOM_CALL` of `shared/contracts/host-random.ts`: 32 random bits. */
declare function __js2b_random_bits(): number;

/** The bits, or an error where no host answers any: anything else would turn into guessable bytes. */
function randomBits(): number {
  const bits = __js2b_random_bits();
  if (Number.isInteger(bits) && bits >= 0 && bits < 2 ** 32) return bits;
  throw new Error("The host has no secure random numbers");
}

/** Fills bytes randomly. */
export type Fill = (bytes: Uint8Array) => Uint8Array;

export function fillRandomly<Bytes extends Uint8Array>(bytes: Bytes): Bytes {
  let bits = 0;
  for (let index = 0; index < bytes.length; index++) {
    bits = index % 4 === 0 ? randomBits() : bits >>> 8;
    bytes[index] = bits;
  }
  return bytes;
}

/** A number from 1 to below `limit`, each as likely as the others. */
export function drawBelow(limit: bigint): bigint {
  const bits = bitsOf(limit);
  const bytes = new Uint8Array(Math.ceil(bits / 8));
  for (;;) {
    const number = numberOfBytes(fillRandomly(bytes)) >> BigInt(8 * bytes.length - bits);
    if (number > 0n && number < limit) return number;
  }
}
