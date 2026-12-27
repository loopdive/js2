// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** Kept from before any test runs. A loop over the 11 MB of a program on a library takes 50 times as long. */
const compare = Buffer.compare;

export const sameBytes = (left: Uint8Array, right: Uint8Array): boolean => compare(left, right) === 0;
