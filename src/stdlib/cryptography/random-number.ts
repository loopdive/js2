// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10776) A module of its own: a program that only wants random bytes gets no BigInt with them. */
import { bitsOf, numberOfBytes } from "./number-bytes.js";
import { fillRandomly } from "./random.js";

/** A number from 1 to below `limit`, each as likely as the others. */
export function drawBelow(limit: bigint): bigint {
  const bits = bitsOf(limit);
  const bytes = new Uint8Array(Math.ceil(bits / 8));
  for (;;) {
    const number = numberOfBytes(fillRandomly(bytes)) >> BigInt(8 * bytes.length - bits);
    if (number > 0n && number < limit) return number;
  }
}
