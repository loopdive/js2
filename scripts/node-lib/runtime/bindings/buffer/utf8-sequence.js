// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * The code point that starts at `bytes[i]` and its length, as the Encoding Standard decodes UTF-8: an ill-formed
 * sequence is U+FFFD over its longest well-formed start.
 */
function utf8At(bytes, i) {
  const first = bytes[i];
  if (first < 0x80) return { point: first, length: 1, valid: true };
  const size =
    first >= 0xc2 && first < 0xe0 ? 2 : first >= 0xe0 && first < 0xf0 ? 3 : first >= 0xf0 && first < 0xf5 ? 4 : 1;
  let point = size === 1 ? 0 : first & (0x7f >> size);
  for (let k = 1; k < size; k++) {
    const next = i + k < bytes.length ? bytes[i + k] : 0;
    const low = k > 1 ? 0x80 : first === 0xe0 ? 0xa0 : first === 0xf0 ? 0x90 : 0x80;
    const high = k > 1 ? 0xbf : first === 0xed ? 0x9f : first === 0xf4 ? 0x8f : 0xbf;
    if (next < low || next > high) return { point: 0xfffd, length: k, valid: false };
    point = (point << 6) | (next & 0x3f);
  }
  return size === 1 ? { point: 0xfffd, length: 1, valid: false } : { point, length: size, valid: true };
}

module.exports = { utf8At };
