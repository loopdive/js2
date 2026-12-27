// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * Kept from before any test runs. A loop over the 11 MB of a program on a library takes 50 times as long. The playground
 * loads this file in a browser, which has no `Buffer`.
 */
const compare: typeof Buffer.compare | undefined = globalThis.Buffer?.compare;

export const sameBytes = (left: Uint8Array, right: Uint8Array): boolean =>
  compare ? compare(left, right) === 0 : left.length === right.length && left.every((byte, at) => byte === right[at]);
