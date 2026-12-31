// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Keys from passwords: PBKDF2 (RFC 8018). */
import type { MakeHasher } from "./block-hasher.js";
import { xorInto } from "./blocks.js";
import { Hmac } from "./hmac.js";

export function pbkdf2(
  make: MakeHasher,
  password: Uint8Array,
  salt: Uint8Array,
  iterations: number,
  length: number,
): Uint8Array<ArrayBuffer> {
  const key = new Uint8Array(length);
  const code = Hmac.of(make, password);
  const salted = code.copy();
  salted.update(salt);
  for (let at = 0, block = 1; at < length; at += code.size, block++) {
    const first = salted.copy();
    first.update(new Uint8Array([block >>> 24, block >>> 16, block >>> 8, block]));
    let last = first.finish();
    const sum = last.slice();
    for (let round = 1; round < iterations; round++) {
      const next = code.copy();
      next.update(last);
      last = next.finish();
      xorInto(sum, 0, last);
    }
    key.set(sum.subarray(0, length - at), at);
  }
  return key;
}
