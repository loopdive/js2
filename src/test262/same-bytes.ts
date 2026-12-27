// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

const compareInLoop = (left: Uint8Array, right: Uint8Array): number =>
  left.length === right.length && left.every((byte, index) => byte === right[index]) ? 0 : 1;

/**
 * Kept from before any test runs. A loop over the 11 MB of a program on a library takes 50 times as long, but the
 * compiler also runs in browsers, which have no `Buffer`.
 */
const compare = globalThis.Buffer?.compare ?? compareInLoop;

export const sameBytes = (left: Uint8Array, right: Uint8Array): boolean => compare(left, right) === 0;
