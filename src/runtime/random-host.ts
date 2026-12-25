// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The host of `EMBEDDER_RANDOM`: 32 bits a call from the secure generator of the global `crypto`. */

/** How many numbers are fetched at once: a call of the generator costs far more than an element. */
const FETCHED = 256;

export function createRandomHost(): () => number {
  const { crypto } = globalThis;
  if (typeof crypto?.getRandomValues !== "function")
    throw new Error("the program uses `crypto`, and this host has no secure random numbers");
  const numbers = new Uint32Array(FETCHED);
  let next = FETCHED;
  return () => {
    if (next === FETCHED) {
      crypto.getRandomValues(numbers);
      next = 0;
    }
    const number = numbers[next]!;
    // Bits that a program has are not kept here.
    numbers[next++] = 0;
    return number;
  };
}
