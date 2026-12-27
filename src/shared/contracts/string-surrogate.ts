// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * True iff `s` contains at least one lone (unpaired) UTF-16 surrogate code unit.
 * Valid high+low surrogate pairs (astral scalars) are NOT lone and return false.
 */
export function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      // high surrogate — needs an immediately-following low surrogate
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++; // consume the valid pair
        continue;
      }
      return true; // lone high
    }
    if (c >= 0xdc00 && c <= 0xdfff) {
      return true; // lone low
    }
  }
  return false;
}
