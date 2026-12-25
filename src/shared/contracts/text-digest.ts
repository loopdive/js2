// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** FNV-1a 64-bit in two halves, because a BigInt per character is several times slower. The prime is 2^40 + 0x1b3. */
function fnv1a64Of(length: number, codeAt: (index: number) => number): string {
  let high = 0xcbf29ce4;
  let low = 0x84222325;
  for (let i = 0; i < length; i++) {
    low = (low ^ codeAt(i)) >>> 0;
    const product = low * 0x1b3;
    high = (high * 0x1b3 + Math.floor(product / 2 ** 32) + low * 2 ** 8) >>> 0;
    low = product >>> 0;
  }
  return [high, low].map((half) => half.toString(16).padStart(8, "0")).join("");
}

/** FNV-1a 64-bit over a string; returns a 16-char lowercase hex digest. */
export const fnv1a64 = (s: string): string => fnv1a64Of(s.length, (index) => s.charCodeAt(index));

export const bytesDigest = (bytes: Uint8Array): string => fnv1a64Of(bytes.length, (index) => bytes[index]!);
